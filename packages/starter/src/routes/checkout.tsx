import { Button } from "../components/ui/button.tsx";
import "./storefront.css";
import { createFileRoute, useRouter } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { useRef, useState } from "react";
import { formatMoney } from "tancommerce/money";
import { z } from "zod";
import {
  checkoutCommand,
  CheckoutRequestError,
  privateHeaders,
  readCheckoutBookmark,
  saveCheckoutBookmark,
} from "../checkout-client.ts";
import { cmsCheckoutRequest } from "../checkout-host.ts";

const amount = z.int().nonnegative();
const quote = z.object({
  version: z.string(),
  currency: z.string(),
  subtotal: amount,
  payableAmount: amount,
  items: z.array(
    z.object({ variantId: z.string(), quantity: amount, unitAmount: amount, lineSubtotal: amount }),
  ),
  adjustments: z.object({ shipping: amount, discount: amount, tax: amount }),
  priceChanges: z.array(
    z.object({
      variantId: z.string(),
      previous: z.object({ unitAmount: amount, currency: z.string() }),
      current: z.object({ unitAmount: amount, currency: z.string() }),
    }),
  ),
});
const load = createServerFn({ method: "GET" }).handler(async () => {
  const response = await cmsCheckoutRequest(getRequest(), "tancommerceGetCheckoutQuote", {});
  const body: unknown = await response.json();
  return z.object({ result: quote }).safeParse(body).data?.result ?? null;
});

export const Route = createFileRoute("/checkout")({
  loader: () => load(),
  headers: () => privateHeaders,
  head: () => ({ meta: [{ title: "Checkout · TanCommerce" }] }),
  component: Checkout,
});

function Checkout() {
  const review = Route.useLoaderData();
  const router = useRouter();
  const retry = useRef<ReturnType<typeof readCheckoutBookmark>>(undefined);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [confirmedId, setConfirmedId] = useState<string>();
  if (!review) {
    return (
      <main className="storefront">
        <h1>Checkout</h1>
        <p>Your cart has no available quote.</p>
        <a href="/">Browse the catalog</a> · <a href="/checkout/recovery">Recover a guest order</a>
      </main>
    );
  }
  const money = (amount: number, currency = review.currency) => formatMoney({ amount, currency });
  async function submit() {
    if (!review) {
      return;
    }
    setBusy(true);
    setNotice("");
    try {
      const existing = retry.current ?? readCheckoutBookmark();
      const request =
        existing?.version === review.version
          ? existing
          : { version: review.version, requestId: crypto.randomUUID() };
      retry.current = request;
      saveCheckoutBookmark(request);
      const checkoutId =
        request.checkoutId ??
        (
          await checkoutCommand(
            "tancommerceConfirmCheckout",
            { quoteVersion: review.version, requestId: request.requestId },
            z.object({ id: z.string() }),
          )
        ).id;
      retry.current = { ...request, checkoutId };
      saveCheckoutBookmark(retry.current);
      setConfirmedId(checkoutId);
      const payment = await checkoutCommand(
        "tancommerceStartCheckout",
        { checkoutId },
        z.object({ url: z.url() }),
      );
      window.location.assign(payment.url);
    } catch (error) {
      if (error instanceof CheckoutRequestError && error.reason === "RESERVATION_EXPIRED") {
        retry.current = undefined;
        saveCheckoutBookmark();
      }
      setNotice(error instanceof Error ? error.message : "Checkout could not be started.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="storefront">
      <a href="/">Back to catalog</a>
      <h1>Review your order</h1>
      <ul>
        {review.items.map((item) => (
          <li key={item.variantId}>
            {item.variantId} × {item.quantity} · {money(item.lineSubtotal)}
          </li>
        ))}
      </ul>
      {review.priceChanges.length > 0 && (
        <section>
          <h2>Updated prices</h2>
          <ul>
            {review.priceChanges.map((line) => (
              <li key={line.variantId}>
                {line.variantId} changed from{" "}
                {money(line.previous.unitAmount, line.previous.currency)} to{" "}
                {money(line.current.unitAmount, line.current.currency)}
              </li>
            ))}
          </ul>
        </section>
      )}
      <dl>
        <dt>Subtotal</dt>
        <dd>{money(review.subtotal)}</dd>
        <dt>Shipping</dt>
        <dd>{money(review.adjustments.shipping)}</dd>
        <dt>Discount</dt>
        <dd>{money(review.adjustments.discount)}</dd>
        <dt>Tax</dt>
        <dd>{money(review.adjustments.tax)}</dd>
        <dt>Total</dt>
        <dd>
          <strong>{money(review.payableAmount)}</strong>
        </dd>
      </dl>
      <form
        method="post"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <Button type="submit" disabled={busy} data-agent-confirm="Starts payment for this order">
          {busy ? "Preparing checkout…" : "Confirm and pay with Stripe"}
        </Button>
        <Button type="button" disabled={busy} onClick={() => void router.invalidate()}>
          Refresh prices
        </Button>
      </form>
      <p role="status">{notice}</p>
      {notice && confirmedId && (
        <a href={"/checkout/result?checkoutId=" + encodeURIComponent(confirmedId)}>
          Check payment status
        </a>
      )}
    </main>
  );
}
