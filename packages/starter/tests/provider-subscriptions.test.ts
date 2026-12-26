import { afterEach, expect, it, vi } from "vite-plus/test";
import { configureProviderSubscriptions } from "../src/provider-subscriptions.server.ts";
import { configureShopperIdentity } from "../src/shopper-session.ts";
import { subscriptionPage, submitSubscription } from "../src/stripe-billing.server.ts";

const origin = "https://store.example.test";
const paystackBinding = {
  subscriptionCode: "SUB_fixture",
  customerCode: "CUS_fixture",
  planCode: "PLN_fixture",
};
const flutterwaveBinding = {
  subscriptionId: 10,
  customerId: 20,
  planId: 30,
  email: "fixture@example.test",
};
const managementUrl =
  "https://paystack.com/manage/subscriptions/fixture?subscription_token=fixture";

function setup() {
  vi.stubEnv("TANCOMMERCE_SITE_ORIGIN", origin);
  configureShopperIdentity((request) => request.headers.get("test-owner"));
  const management = vi.fn(async () => managementUrl);
  const cancel = vi.fn(async () => ({ status: "cancelled" }));
  configureProviderSubscriptions({
    paystack: {
      resolveBinding: async (owner) => (owner === "shopper" ? paystackBinding : null),
      client: { read: async () => ({ status: "active" }), managementUrl: management },
    },
    flutterwave: {
      resolveBinding: async (owner) => (owner === "shopper" ? flutterwaveBinding : null),
      client: { read: async () => ({ status: "active" }), cancel },
    },
  });
  return { management, cancel };
}

function post(intent: string, owner: string, source = origin) {
  return new Request(`${origin}/account/subscription`, {
    method: "POST",
    headers: { origin: source, "test-owner": owner },
    body: new URLSearchParams({ intent, subscriptionId: "999", subscriptionCode: "SUB_untrusted" }),
  });
}

afterEach(() => {
  configureProviderSubscriptions();
  configureShopperIdentity();
  vi.unstubAllEnvs();
});

it("displays provider subscriptions without configuring Stripe and uses owned bindings for actions", async () => {
  const { management, cancel } = setup();
  const page = await subscriptionPage(
    new Request(`${origin}/account/subscription`, { headers: { "test-owner": "shopper" } }),
  );
  expect(page).toMatchObject({
    providers: { paystack: { status: "active" }, flutterwave: { status: "active" } },
  });

  const paystack = await submitSubscription(post("paystack-manage", "shopper"));
  expect(paystack.status).toBe(303);
  expect(paystack.headers.get("location")).toBe(managementUrl);
  expect(management).toHaveBeenCalledExactlyOnceWith(paystackBinding);

  const flutterwave = await submitSubscription(post("flutterwave-cancel", "shopper"));
  expect(flutterwave.status).toBe(303);
  expect(flutterwave.headers.get("location")).toBe(`${origin}/account/subscription`);
  expect(cancel).toHaveBeenCalledExactlyOnceWith(flutterwaveBinding);
});

it("rejects cross-origin, signed-out and unrelated subscription management requests", async () => {
  const { management, cancel } = setup();
  expect(
    (await submitSubscription(post("flutterwave-cancel", "shopper", "https://other.example")))
      .status,
  ).toBe(403);
  expect((await submitSubscription(post("paystack-manage", ""))).status).toBe(403);
  expect((await submitSubscription(post("flutterwave-cancel", "other"))).status).toBe(403);
  expect(management).not.toHaveBeenCalled();
  expect(cancel).not.toHaveBeenCalled();
});
