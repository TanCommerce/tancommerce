import { getStorage } from "@tanstack/cms-core/server";
import { afterEach, expect, it, vi } from "vite-plus/test";
import "./checkout-host-fixture.ts";
import { configureShopperIdentity } from "../src/shopper-session.ts";
import { configureStripeBilling, submitSubscription } from "../src/stripe-billing.server.ts";

const origin = "https://store.example.test";

afterEach(() => {
  configureStripeBilling();
  configureShopperIdentity();
});

it("persists only the host-resolved billing country for a subscription signup", async () => {
  configureShopperIdentity((request) =>
    request.headers.get("test-owner") === "shopper" ? "shopper" : null,
  );
  const resolveCustomer = vi.fn(async () => ({
    customerId: "cus_subcountry123",
    email: "shopper@example.test",
    billingCountry: "gb",
  }));
  const fetch = vi.fn<typeof globalThis.fetch>(async (request) => {
    const url = new URL(String(request));
    if (url.pathname === "/v1/account") {
      return Response.json({ id: "acct_subcountry123", livemode: false });
    }
    if (url.pathname === "/v1/checkout/sessions") {
      return Response.json({
        id: "cs_test_subscription_country",
        url: "https://checkout.stripe.com/c/pay/cs_test_subscription_country",
      });
    }
    return new Response("Unexpected Stripe request", { status: 404 });
  });
  vi.stubGlobal("fetch", fetch);
  configureStripeBilling({
    secretKey: "sk_test_subscriptioncountry",
    webhookSecret: "whsec_subscription_country",
    priceId: "price_subcountry123",
    planLabel: "Test plan",
    resolveCustomer,
  });
  const requestId = "0ef9274b-55d8-4c3b-809e-13faf7417049";
  const response = await submitSubscription(
    new Request(`${origin}/account/subscription`, {
      method: "POST",
      headers: { origin, "test-owner": "shopper" },
      body: new URLSearchParams({ requestId, billingCountrySnapshot: "US" }),
    }),
  );

  expect(resolveCustomer).toHaveBeenCalledExactlyOnceWith("shopper");
  expect(fetch).toHaveBeenCalled();
  expect(response.status).toBe(303);
  expect(response.headers.get("location")).toBe(
    "https://checkout.stripe.com/c/pay/cs_test_subscription_country",
  );
  const rows = await (
    await getStorage()
  ).queryDocuments({
    collections: ["stripe_billing_record"],
    limit: 10,
  });
  expect(rows.items.map(({ doc }) => doc.data)).toContainEqual(
    expect.objectContaining({
      customerId: "cus_subcountry123",
      billingCountrySnapshot: "GB",
    }),
  );
});
