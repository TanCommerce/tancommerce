import { randomUUID } from "node:crypto";
import Stripe from "stripe";
import { expect, it, vi } from "vite-plus/test";
import {
  createStripeBillingReconciler,
  readStorefrontStripeRenewal,
  setStorefrontStripeCancellation,
  startStorefrontStripeSubscription,
} from "../src/stripe-billing-store.ts";
import "./checkout-fixture.ts";

it("changes renewal only for the bound customer and verifies the provider state", async () => {
  const signupId = randomUUID();
  const scope = { account: "acct_fixture", livemode: false };
  const subscription = {
    id: "sub_fixture",
    livemode: false,
    customer: "cus_fixture",
    metadata: { tancommerceSignup: signupId },
    items: { has_more: false, data: [{ price: { id: "price_fixture" } }] },
    status: "active",
    cancel_at_period_end: false,
  };
  const updates: Array<{ body: URLSearchParams; key: string | null }> = [];
  const fetch = vi.fn<typeof globalThis.fetch>(async (request, options) => {
    const path = new URL(String(request)).pathname;
    if (path === "/v1/checkout/sessions") {
      return Response.json({
        id: "cs_test_fixture",
        url: "https://checkout.stripe.com/c/pay/fixture",
      });
    }
    if (path === "/v1/subscriptions/sub_fixture") {
      if (options?.method === "POST") {
        const body = new URLSearchParams(String(options.body));
        updates.push({ body, key: new Headers(options.headers).get("idempotency-key") });
        subscription.cancel_at_period_end = body.get("cancel_at_period_end") === "true";
      }
      return Response.json(subscription);
    }
    return Response.json({}, { status: 404 });
  });
  const stripe = new Stripe("sk_test_fixture", { httpClient: Stripe.createFetchHttpClient(fetch) });
  await startStorefrontStripeSubscription(stripe, scope, {
    owner: "shopper",
    customerId: "cus_fixture",
    priceId: "price_fixture",
    email: "billing@example.test",
    successUrl: "https://store.example.test/account/subscription",
    cancelUrl: "https://store.example.test/account/subscription",
    requestId: signupId,
  });
  const notice = await stripe.subscriptions.retrieve(subscription.id);
  await createStripeBillingReconciler(stripe, scope)(notice);
  const input = {
    owner: "shopper",
    customerId: "cus_fixture",
    signupId,
    requestId: randomUUID(),
    cancel: true,
  };
  const before = fetch.mock.calls.length;
  expect(await setStorefrontStripeCancellation(stripe, scope, { ...input, owner: "other" })).toBe(
    false,
  );
  expect(
    await setStorefrontStripeCancellation(stripe, scope, { ...input, customerId: "cus_other" }),
  ).toBe(false);
  expect(fetch).toHaveBeenCalledTimes(before);
  expect(await setStorefrontStripeCancellation(stripe, scope, input)).toBe(true);
  expect(updates).toHaveLength(1);
  expect(updates[0]?.body.get("cancel_at_period_end")).toBe("true");
  expect(updates[0]?.key).toContain(input.requestId);
  expect(await setStorefrontStripeCancellation(stripe, scope, input)).toBe(true);
  expect(updates).toHaveLength(1);
  expect(
    await setStorefrontStripeCancellation(stripe, scope, {
      ...input,
      requestId: randomUUID(),
      cancel: false,
    }),
  ).toBe(true);
  expect(updates).toHaveLength(2);

  subscription.customer = "cus_other";
  await expect(readStorefrontStripeRenewal(stripe, scope, input)).rejects.toThrow("does not match");
  subscription.customer = "cus_fixture";
  subscription.status = "canceled";
  expect(await setStorefrontStripeCancellation(stripe, scope, input)).toBe(false);
  expect(updates).toHaveLength(2);
});
