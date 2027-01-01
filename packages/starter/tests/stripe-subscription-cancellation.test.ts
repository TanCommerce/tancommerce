import { randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { configureShopperIdentity } from "../src/shopper-session.ts";
import {
  configureStripeBilling,
  processStripeBillingReminderJob,
  subscriptionPage,
  submitSubscription,
} from "../src/stripe-billing.server.ts";

const origin = "https://store.example.test";

afterEach(() => {
  configureStripeBilling();
  configureShopperIdentity();
  vi.unstubAllEnvs();
});

it("reports that the host reminder job is unconfigured without creating Stripe work", async () => {
  configureStripeBilling();
  await expect(processStripeBillingReminderJob()).resolves.toEqual({
    sent: 0,
    retried: 0,
    skipped: 0,
    unavailable: "not_configured",
  });
});

it("rejects untrusted cancellation forms before contacting Stripe", async () => {
  vi.stubEnv("TANCOMMERCE_SITE_ORIGIN", origin);
  configureShopperIdentity((request) => request.headers.get("test-owner"));
  configureStripeBilling({
    secretKey: "sk_test_fixture",
    webhookSecret: "whsec_fixture",
    priceId: "price_fixture",
    planLabel: "Plan",
    resolveCustomer: async (owner) =>
      owner === "shopper" ? { customerId: "cus_fixture", email: "billing@example.test" } : null,
  });
  const fetch = vi.fn<typeof globalThis.fetch>();
  vi.stubGlobal("fetch", fetch);
  function post(source: string, owner: string, signup: string) {
    return new Request(`${origin}/account/subscription`, {
      method: "POST",
      headers: { origin: source, "test-owner": owner },
      body: new URLSearchParams({ intent: "stripe-cancel", signup, requestId: randomUUID() }),
    });
  }
  expect(
    (await submitSubscription(post("https://other.example", "shopper", randomUUID()))).status,
  ).toBe(403);
  expect((await submitSubscription(post(origin, "", randomUUID()))).status).toBe(403);
  expect((await submitSubscription(post(origin, "other", randomUUID()))).status).toBe(403);
  expect((await submitSubscription(post(origin, "shopper", "invalid"))).status).toBe(400);
  expect(fetch).not.toHaveBeenCalled();
});

it("offers a host account recovery link with a local subscription return path", async () => {
  vi.stubEnv("TANCOMMERCE_SITE_ORIGIN", origin);
  configureShopperIdentity(() => null);
  const signup = randomUUID();
  const resolveCustomer = vi.fn(async () => null);
  const accountRecoveryUrl = vi.fn(
    (returnTo: string) => `/recover?returnTo=${encodeURIComponent(returnTo)}`,
  );
  const options = {
    secretKey: "sk_test_fixture",
    webhookSecret: "whsec_fixture",
    priceId: "price_fixture",
    planLabel: "Plan",
    resolveCustomer,
    accountRecoveryUrl,
  };
  configureStripeBilling(options);
  const request = new Request(`${origin}/account/subscription`);
  const page = await subscriptionPage(request, signup, true);
  const returnTo = `/account/subscription?signup=${signup}&history=true`;
  expect(accountRecoveryUrl).toHaveBeenCalledExactlyOnceWith(returnTo);
  expect(page).toMatchObject({
    kind: "sign-in",
    recoveryUrl: `${origin}/recover?returnTo=${encodeURIComponent(returnTo)}`,
  });
  expect(resolveCustomer).not.toHaveBeenCalled();
  configureStripeBilling({
    ...options,
    accountRecoveryUrl: () => "https://user:password@example.test/recovery",
  });
  expect(await subscriptionPage(request)).not.toHaveProperty("recoveryUrl");
});
