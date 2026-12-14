import { StoreShell } from "../store-shell.tsx";
import { Card, CardContent } from "../components/ui/card.tsx";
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
import { CartAction } from "./cart-actions.tsx";
import { ProductImage } from "../product-image.tsx";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "../components/ui/field.tsx";
import { Input } from "../components/ui/input.tsx";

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
const availableProvider = z.object({
  id: z.string(),
  label: z.string(),
  currency: z.string(),
  style: z.string(),
  paymentMethods: z.array(z.string()),
  features: z.array(z.string()),
  marketplace: z.object({ timing: z.string(), feeBearer: z.string() }).nullable(),
});
const load = createServerFn({ method: "GET" }).handler(async () => {
  const response = await cmsCheckoutRequest(getRequest(), "tancommerceGetCheckoutQuote", {});
  const body: unknown = await response.json();
  const result = z.object({ result: quote }).safeParse(body).data?.result;
  if (!result) {
    return null;
  }
  const { readCatalog } = await import("tancommerce/catalog");
  const products = await readCatalog();
  const productDetails = new Map(
    products.flatMap((product) =>
      product.variants.map(
        (variant) => [variant.id, { title: product.title, image: product.image }] as const,
      ),
    ),
  );
  return {
    ...result,
    items: result.items.map((item) => ({
      ...item,
      title: productDetails.get(item.variantId)?.title ?? item.variantId,
      image: productDetails.get(item.variantId)?.image ?? null,
    })),
  };
});

export const Route = createFileRoute("/checkout")({
  loader: () => load(),
  headers: () => ({ ...privateHeaders, "referrer-policy": "same-origin" }),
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
  const [email, setEmail] = useState("");
  const [paymentProviders, setPaymentProviders] = useState<
    Array<z.infer<typeof availableProvider>>
  >([]);
  const [selectedProvider, setSelectedProvider] = useState("");
  if (!review) {
    return (
      <StoreShell>
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-5 py-10 sm:py-16">
          <h1 className="m-0 text-3xl font-semibold tracking-tight sm:text-4xl">Checkout</h1>
          <Card>
            <CardContent className="flex flex-col gap-4">
              <h2 className="m-0 text-lg font-semibold">Order review unavailable</h2>
              <p>Your cart has no available quote. Browse the catalog or try again.</p>
              <div className="flex flex-wrap gap-2">
                <Button render={<a href="/" />}>Browse the catalog</Button>
                <Button variant="outline" render={<a href="/checkout/recovery" />}>
                  Recover a guest order
                </Button>
              </div>
            </CardContent>
          </Card>
        </div>
      </StoreShell>
    );
  }
  const money = (amount: number, currency = review.currency) => formatMoney({ amount, currency });
  async function startPayment(checkoutId: string, providerId?: string) {
    const payment = providerId
      ? await checkoutCommand(
          "tancommerceStartProviderCheckout",
          { checkoutId, customerEmail: email.trim(), providerId },
          z.object({ url: z.url() }),
        )
      : await checkoutCommand(
          "tancommerceStartCheckout",
          { checkoutId, customerEmail: email.trim() },
          z.object({ url: z.url() }),
        );
    window.location.assign(payment.url);
  }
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
      if (selectedProvider && paymentProviders.length > 1) {
        await startPayment(checkoutId, selectedProvider);
        return;
      }
      const response = await fetch(
        "/api/cms/v1/ops/tancommerceListPaymentProviders?input=" +
          encodeURIComponent(JSON.stringify({ checkoutId })),
        { headers: { accept: "application/json" } },
      );
      if (response.status === 404) {
        // Older hosts and the default starter configuration use native Stripe checkout.
        await startPayment(checkoutId);
        return;
      }
      const body: unknown = await response.json();
      if (!response.ok) {
        throw new CheckoutRequestError("Available payment methods could not be loaded.");
      }
      const result = z.object({ result: z.array(availableProvider) }).safeParse(body).data?.result;
      if (!result?.length) {
        throw new CheckoutRequestError("No payment method is available for this order.");
      }
      if (result.length === 1) {
        await startPayment(checkoutId, result[0].id);
        return;
      }
      setPaymentProviders(result);
      setSelectedProvider(result[0].id);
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
    <StoreShell>
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-5 py-10 sm:py-16">
        <a href="/">Back to catalog</a>
        <h1 className="m-0 text-3xl font-semibold tracking-tight sm:text-4xl">Review your order</h1>
        <p className="m-0 text-muted-foreground">
          Check your items and total before continuing to secure payment.
        </p>
        <Card aria-label="Order summary">
          <CardContent className="flex flex-col gap-4">
            <h2 className="m-0 text-lg font-semibold">Order summary</h2>
            <ul className="m-0 flex list-none flex-col gap-5 p-0">
              {review.items.map((item) => (
                <li key={item.variantId}>
                  <div className="flex items-start gap-4">
                    {item.image ? (
                      <ProductImage
                        src={item.image}
                        alt=""
                        width={96}
                        sizes="96px"
                        className="size-20 shrink-0 rounded-lg object-cover sm:size-24"
                      />
                    ) : (
                      <div
                        aria-hidden="true"
                        className="size-20 shrink-0 rounded-lg bg-muted sm:size-24"
                      />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap justify-between gap-2">
                        <strong>{item.title}</strong>
                        <strong>{money(item.lineSubtotal)}</strong>
                      </div>
                      <p className="text-sm text-muted-foreground">
                        {money(item.unitAmount)} each · {item.variantId}
                      </p>
                      <div className="flex flex-wrap items-end gap-3">
                        <CartAction
                          variantId={item.variantId}
                          showQuantity
                          initialQuantity={item.quantity}
                          editing
                        />
                        <form
                          method="post"
                          action="/checkout/cart"
                          aria-label={`Remove ${item.title} from cart`}
                        >
                          <input type="hidden" name="quantity" value="0" />
                          <Button
                            variant="ghost"
                            type="submit"
                            name="variantId"
                            value={item.variantId}
                            aria-label={`Remove ${item.title}`}
                          >
                            Remove
                          </Button>
                        </form>
                      </div>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
            {review.priceChanges.length > 0 && (
              <section>
                <h2 className="m-0 text-lg font-semibold">Updated prices</h2>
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
            <dl className="m-0 grid grid-cols-[1fr_auto] gap-x-4 gap-y-3 border-t border-border pt-4 [&_dd]:m-0 [&_dd]:text-right">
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
          </CardContent>
        </Card>
        <form
          className="flex flex-col items-start gap-4"
          method="post"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="checkout-email">Email address</FieldLabel>
              <Input
                id="checkout-email"
                name="email"
                type="email"
                autoComplete="email"
                spellCheck={false}
                required
                maxLength={254}
                aria-describedby="checkout-email-description"
                value={email}
                onChange={(event) => setEmail(event.currentTarget.value)}
              />
              <FieldDescription id="checkout-email-description">
                This email will be prefilled on the secure payment page.
              </FieldDescription>
            </Field>
            {paymentProviders.length > 1 && (
              <Field>
                <FieldLabel htmlFor="checkout-payment-provider">Payment method</FieldLabel>
                <select
                  id="checkout-payment-provider"
                  name="paymentProvider"
                  value={selectedProvider}
                  onChange={(event) => setSelectedProvider(event.currentTarget.value)}
                  className="min-h-10 rounded-md border border-input bg-background px-3"
                >
                  {paymentProviders.map((provider) => (
                    <option key={provider.id} value={provider.id}>
                      {provider.label}
                    </option>
                  ))}
                </select>
                <FieldDescription>
                  Payment methods are selected by the store and depend on your order currency.
                </FieldDescription>
              </Field>
            )}
          </FieldGroup>
          <div className="flex flex-wrap gap-3">
            <Button
              type="submit"
              disabled={busy}
              data-agent-confirm="Starts payment for this order"
            >
              {busy
                ? "Preparing checkout…"
                : paymentProviders.length > 1
                  ? "Pay with selected method"
                  : "Continue to secure payment"}
            </Button>
            <Button
              variant="outline"
              type="button"
              disabled={busy}
              onClick={() => void router.invalidate()}
            >
              Refresh prices
            </Button>
          </div>
        </form>
        <p role="status">{notice}</p>
        {notice && confirmedId && (
          <a href={"/checkout/result?checkoutId=" + encodeURIComponent(confirmedId)}>
            Check payment status
          </a>
        )}
      </div>
    </StoreShell>
  );
}
