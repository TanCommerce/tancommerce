import { StoreShell } from "../store-shell.tsx";
import { Card, CardContent } from "../components/ui/card.tsx";
import { Button } from "../components/ui/button.tsx";
import "./storefront.css";
import { createFileRoute, useRouter } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { useCallback, useState } from "react";
import { z } from "zod";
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
const status = z.object({
  checkoutId: z.string(),
  paymentStatus: z.enum(["pending", "paid", "failed", "expired", "no_payment_required"]),
  fulfillmentStatus: z.enum(["ready", "exception"]).nullable(),
  orderId: z.string().nullable(),
});

const load = createServerFn({ method: "GET" })
  .validator(search)
  .handler(async ({ data }) => {
    if (!data.checkoutId) {
      return null;
    }
    const response = await cmsCheckoutRequest(getRequest(), "tancommerceGetCheckoutStatus", {
      checkoutId: data.checkoutId,
    });
    const body: unknown = await response.json();
    return z.object({ result: status }).safeParse(body).data?.result ?? null;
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
  const checking = useCheckoutStatusRefresh(result?.checkoutId, result?.paymentStatus, refresh);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  async function cancel() {
    if (!result) {
      return;
    }
    setBusy(true);
    try {
      const cancelled = await checkoutCommand(
        "tancommerceCancelCheckout",
        { checkoutId: result.checkoutId },
        cancellationResult,
      );
      setNotice(outcomes[cancelled.outcome]);
      if (
        cancelled.outcome === "cancelled" &&
        readCheckoutBookmark()?.checkoutId === result.checkoutId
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
              (result?.paymentStatus === "failed" || result?.paymentStatus === "expired") &&
              readCheckoutBookmark()?.checkoutId === result.checkoutId
            ) {
              saveCheckoutBookmark();
            }
          }}
        >
          Back to checkout
        </a>
        <h1 className="m-0 text-3xl font-semibold tracking-tight sm:text-4xl">Checkout status</h1>
        {result ? (
          <Card>
            <CardContent className="flex flex-col gap-4">
              <p role="status">
                {checking ? "Confirming your payment…" : paymentMessages[result.paymentStatus]}
              </p>
              {result.fulfillmentStatus === "exception" && (
                <p>
                  Your payment was received. The store needs to resolve a stock issue with your
                  order.
                </p>
              )}
              {result.fulfillmentStatus === "ready" && <p>Your order is ready for fulfillment.</p>}
              {result.orderId && (
                <p>
                  Order reference <strong>{result.orderId}</strong>
                </p>
              )}
              {result.paymentStatus === "pending" && (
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
