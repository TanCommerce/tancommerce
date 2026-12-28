import { paymentElementHandoff, StripePaymentElementForm } from "../stripe-payment-element.tsx";
import { StoreShell } from "../store-shell.tsx";
import { Card, CardContent } from "../components/ui/card.tsx";
import { Button } from "../components/ui/button.tsx";
import "./storefront.css";
import { createFileRoute, useRouter } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { useCallback, useState } from "react";
import { z } from "zod";
import { PresentedMoney } from "../currency-presentation.tsx";
import {
  cancellationResult,
  checkoutCommand,
  privateHeaders,
  readCheckoutBookmark,
  saveCheckoutBookmark,
} from "../checkout-client.ts";
import { cmsCheckoutRequest } from "../checkout-host.ts";
import { useCheckoutStatusRefresh } from "../checkout-status-refresh.ts";

const search = z.object({ checkoutId: z.string().optional() });
const onlineStatus = z.object({
  checkoutId: z.string(),
  paymentStatus: z.enum(["pending", "paid", "failed", "expired", "no_payment_required"]),
  fulfillmentStatus: z.enum(["ready", "exception"]).nullable(),
  orderId: z.string().nullable(),
  canResumePaymentElement: z.literal(true).optional(),
});
const offlineOrder = z.object({
  orderId: z.string(),
  status: z.string(),
  paymentStatus: z.enum([
    "unpaid",
    "authorized",
    "paid",
    "no_payment_required",
    "failed",
    "refunded",
    "partially_refunded",
  ]),
  amount: z.number().int().positive(),
  currency: z.string().length(3),
  offlinePayment: z.object({
    method: z.enum(["bank_transfer", "cheque", "cod"]),
    title: z.string(),
    description: z.string(),
    instructions: z.string(),
    bankAccounts: z
      .array(
        z.object({
          accountName: z.string(),
          accountNumber: z.string(),
          bankName: z.string(),
          sortCode: z.string().optional(),
          iban: z.string().optional(),
          bic: z.string().optional(),
        }),
      )
      .optional(),
    dueAmount: z.number().int().positive(),
    currency: z.string().length(3),
  }),
  receipt: z
    .object({
      outcome: z.enum(["cleared", "collected"]),
      amount: z.number().int().positive(),
      currency: z.string().length(3),
      recordedAt: z.string(),
    })
    .nullable(),
});
const offlinePaymentMessages = {
  unpaid: "Payment is due. Follow the instructions below.",
  authorized: "Payment is awaiting confirmation from the store.",
  paid: "Your offline payment was recorded by store staff.",
  no_payment_required: "No payment was required for this order.",
  failed: "This offline payment is marked failed. Contact the store for next steps.",
  refunded: "This order is marked refunded. Contact the store for refund details.",
  partially_refunded: "This order is marked partially refunded. Contact the store for details.",
} satisfies Record<z.infer<typeof offlineOrder>["paymentStatus"], string>;
const load = createServerFn({ method: "GET" })
  .validator(search)
  .handler(async ({ data }) => {
    if (!data.checkoutId) {
      return null;
    }
    const offlineResponse = await cmsCheckoutRequest(
      getRequest(),
      "tancommerceGetOfflinePaymentOrder",
      { orderId: data.checkoutId },
    );
    if (offlineResponse.ok) {
      const body: unknown = await offlineResponse.json();
      const order = z.object({ result: offlineOrder }).safeParse(body).data?.result;
      if (order) {
        return { kind: "offline" as const, ...order };
      }
    }
    const response = await cmsCheckoutRequest(getRequest(), "tancommerceGetCheckoutStatus", {
      checkoutId: data.checkoutId,
    });
    const body: unknown = await response.json();
    const result = z.object({ result: onlineStatus }).safeParse(body).data?.result;
    return result ? { kind: "online" as const, ...result } : null;
  });

const outcomes = {
  cancelled: "Checkout cancelled. The stock hold has been released.",
  pending: "Stripe has not confirmed that this checkout can be cancelled. Check again shortly.",
  payment_detected: "Stripe reports a payment. Check the payment status before trying again.",
  already_completed: "This order is complete. No payment was required.",
};

const paymentMessages = {
  pending: "Your payment is still pending.",
  paid: "Your payment was successful.",
  failed: "Your payment failed.",
  expired: "This checkout has expired.",
  no_payment_required: "No payment was required for this order.",
};

export const Route = createFileRoute("/checkout/result")({
  validateSearch: search,
  loaderDeps: ({ search }) => search,
  loader: ({ deps }) => load({ data: deps }),
  headers: () => privateHeaders,
  head: () => ({ meta: [{ title: "Checkout status · TanCommerce" }] }),
  component: Result,
});

function Result() {
  const result = Route.useLoaderData();
  const router = useRouter();
  const refresh = useCallback(() => router.invalidate(), [router]);
  const online = result?.kind === "online" ? result : undefined;
  const checking = useCheckoutStatusRefresh(online?.checkoutId, online?.paymentStatus, refresh);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [stripePayment, setStripePayment] = useState<{
    checkoutId: string;
    payment: z.infer<typeof paymentElementHandoff>;
  }>();
  const resumed = stripePayment?.checkoutId === online?.checkoutId ? stripePayment : undefined;
  async function resumePayment() {
    if (!online?.canResumePaymentElement || busy) {
      return;
    }
    setBusy(true);
    setNotice("");
    try {
      const { paymentElement } = await checkoutCommand(
        "tancommerceStartCheckout",
        { checkoutId: online.checkoutId, resumePaymentElement: true },
        z.object({ paymentElement: paymentElementHandoff }),
      );
      setStripePayment({ checkoutId: online.checkoutId, payment: paymentElement });
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Payment could not be resumed.");
      await refresh();
    } finally {
      setBusy(false);
    }
  }
  async function cancel() {
    if (!online) {
      return;
    }
    setBusy(true);
    try {
      const cancelled = await checkoutCommand(
        "tancommerceCancelCheckout",
        { checkoutId: online.checkoutId },
        cancellationResult,
      );
      setNotice(outcomes[cancelled.outcome]);
      if (
        cancelled.outcome === "cancelled" &&
        readCheckoutBookmark()?.checkoutId === online.checkoutId
      ) {
        saveCheckoutBookmark();
      }
      await router.invalidate();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Cancellation is unavailable.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <StoreShell>
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-5 py-10 sm:py-16">
        <a
          href="/checkout"
          onClick={() => {
            if (
              online &&
              (online.paymentStatus === "failed" || online.paymentStatus === "expired") &&
              readCheckoutBookmark()?.checkoutId === online.checkoutId
            ) {
              saveCheckoutBookmark();
            }
          }}
        >
          Back to checkout
        </a>
        <h1 className="m-0 text-3xl font-semibold tracking-tight sm:text-4xl">Checkout status</h1>
        {result?.kind === "offline" ? (
          <Card>
            <CardContent className="flex flex-col gap-4">
              <h2 className="m-0 text-lg font-semibold">{result.offlinePayment.title}</h2>
              <p role="status" aria-live="polite">
                {offlinePaymentMessages[result.paymentStatus]}
              </p>
              <p>{result.offlinePayment.description}</p>
              <p>
                {result.paymentStatus === "unpaid" ? "Amount due" : "Order amount"}{" "}
                <strong>
                  <PresentedMoney
                    value={{
                      amount: result.offlinePayment.dueAmount,
                      currency: result.offlinePayment.currency,
                    }}
                  />
                </strong>
              </p>
              <p>
                Order reference <strong>{result.orderId}</strong>
              </p>
              <section aria-labelledby="offline-payment-instructions-heading">
                <h3 id="offline-payment-instructions-heading">Payment instructions</h3>
                <p className="whitespace-pre-wrap">{result.offlinePayment.instructions}</p>
              </section>
              {result.offlinePayment.method === "bank_transfer" && (
                <section aria-labelledby="offline-payment-bank-details-heading">
                  <h3 id="offline-payment-bank-details-heading">Bank account details</h3>
                  {result.offlinePayment.bankAccounts?.map((account, index) => (
                    <dl key={`${account.bankName}-${index}`}>
                      <dt>Bank</dt>
                      <dd>{account.bankName}</dd>
                      <dt>Account name</dt>
                      <dd>{account.accountName}</dd>
                      <dt>Account number</dt>
                      <dd>{account.accountNumber}</dd>
                      {account.sortCode && (
                        <>
                          <dt>Sort code</dt>
                          <dd>{account.sortCode}</dd>
                        </>
                      )}
                      {account.iban && (
                        <>
                          <dt>IBAN</dt>
                          <dd>{account.iban}</dd>
                        </>
                      )}
                      {account.bic && (
                        <>
                          <dt>BIC</dt>
                          <dd>{account.bic}</dd>
                        </>
                      )}
                    </dl>
                  ))}
                </section>
              )}
              {result.receipt && (
                <p>
                  {result.receipt.outcome === "collected" ? "Cash collection" : "Receipt"} recorded
                  at {result.receipt.recordedAt}.
                </p>
              )}
              <Button
                variant="outline"
                type="button"
                disabled={busy}
                onClick={() => void router.invalidate()}
              >
                Refresh order status
              </Button>
            </CardContent>
          </Card>
        ) : online ? (
          <Card>
            <CardContent className="flex flex-col gap-4">
              <p role="status">
                {checking ? "Confirming your payment…" : paymentMessages[online.paymentStatus]}
              </p>
              {online.fulfillmentStatus === "exception" && (
                <p>
                  Your payment was received. The store needs to resolve a stock issue with your
                  order.
                </p>
              )}
              {online.fulfillmentStatus === "ready" && <p>Your order is ready for fulfillment.</p>}
              {online.orderId && (
                <p>
                  Order reference <strong>{online.orderId}</strong>
                </p>
              )}
              {online.canResumePaymentElement &&
                (resumed ? (
                  <>
                    <p>
                      Total:{" "}
                      <PresentedMoney
                        value={{
                          amount: resumed.payment.amount,
                          currency: resumed.payment.currency,
                        }}
                      />
                    </p>
                    <StripePaymentElementForm
                      payment={resumed.payment}
                      onConfirmed={() => {
                        setStripePayment(undefined);
                        void refresh();
                      }}
                    />
                  </>
                ) : (
                  <Button type="button" disabled={busy} onClick={() => void resumePayment()}>
                    Resume payment
                  </Button>
                ))}
              {online.paymentStatus === "pending" && (
                <form
                  className="flex flex-wrap gap-3"
                  method="post"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void cancel();
                  }}
                >
                  <Button type="submit" disabled={busy}>
                    Cancel unpaid checkout
                  </Button>
                </form>
              )}
              <Button
                variant="outline"
                type="button"
                disabled={busy}
                onClick={() => void router.invalidate()}
              >
                Refresh status
              </Button>
            </CardContent>
          </Card>
        ) : (
          <Card>
            <CardContent className="flex flex-col gap-4">
              <h2 className="m-0 text-lg font-semibold">Checkout unavailable</h2>
              <p>This checkout is unavailable in your current session.</p>
            </CardContent>
          </Card>
        )}
        <p role="status">{notice}</p>
        <a href="/checkout/recovery">Recover a guest order</a>
      </div>
    </StoreShell>
  );
}
