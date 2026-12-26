import { createHash } from "node:crypto";
import { afterEach, expect, it, vi } from "vite-plus/test";
import {
  createStripeRecipientForOnboardingOnce,
  verifyStripeRecipientOnboardingEvidence,
} from "../src/payment-provider/stripe-recipient-onboarding.ts";

const now = Date.now();
const input = {
  scope: { marketplace: "shop", account: "acct_platform", environment: "test" } as const,
  secretKey: "sk_test_fixture",
  sellerSubject: "seller-subject-123",
  contactEmail: "seller@example.test",
  challengeToken: "b".repeat(64),
  accountRequestId: "11111111-1111-4111-8111-111111111111",
  requestExpiresAt: now + 600_000,
  country: "US",
  currency: "USD",
  dashboard: "none" as const,
  feesCollector: "stripe" as const,
  lossesCollector: "stripe" as const,
};

function binding(value: typeof input) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        "tancommerce-stripe-recipient-onboarding-v1",
        value.scope.marketplace,
        value.scope.account,
        value.scope.environment,
        value.sellerSubject,
        value.challengeToken,
        value.accountRequestId,
        value.country,
        value.currency,
      ]),
    )
    .digest("hex");
}

const account = {
  id: "acct_seller",
  object: "v2.core.account",
  applied_configurations: ["recipient"],
  closed: false,
  livemode: false,
  identity: { country: "US" },
  defaults: { currency: "usd" },
  metadata: { tancommerce_onboarding_binding: binding(input) },
  configuration: {
    recipient: {
      applied: "2026-12-13T00:00:00.000Z",
      capabilities: {
        stripe_balance: { stripe_transfers: { status: "pending", status_details: [] } },
      },
    },
  },
};

afterEach(() => vi.unstubAllGlobals());

function stub(options: { account?: unknown; failCreate?: boolean } = {}) {
  const calls: Array<{ url: URL; method: string; body: string; idempotency: string | null }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (value: string | Request | URL, init?: RequestInit) => {
      const url = new URL(
        typeof value === "string" ? value : "url" in value ? value.url : value.href,
      );
      const method = init?.method ?? "GET";
      calls.push({
        url,
        method,
        body: typeof init?.body === "string" ? init.body : "",
        idempotency: new Headers(init?.headers).get("idempotency-key"),
      });
      if (url.pathname === "/v1/account") {
        return Response.json({ id: "acct_platform", object: "account" });
      }
      if (url.pathname === "/v2/core/accounts" && method === "POST") {
        if (options.failCreate) {
          throw new Error("provider request outcome unknown");
        }
        return Response.json(options.account ?? account);
      }
      if (url.pathname === "/v2/core/accounts/acct_seller") {
        return Response.json(options.account ?? account);
      }
      return new Response(null, { status: 404 });
    }),
  );
  return calls;
}

it("creates one recipient-only account with a seller binding and transfer capability", async () => {
  const calls = stub();
  expect(await createStripeRecipientForOnboardingOnce(input)).toEqual({
    status: "created",
    recipientId: "acct_seller",
    country: "US",
    currency: "USD",
    transferCapability: "pending",
  });
  const create = calls.find((call) => call.method === "POST");
  expect(create?.idempotency).toMatch(/^tancommerce-recipient-[a-f0-9]{64}$/);
  expect(JSON.parse(create?.body ?? "{}")).toMatchObject({
    configuration: {
      recipient: { capabilities: { stripe_balance: { stripe_transfers: { requested: true } } } },
    },
    dashboard: "none",
    contact_email: input.contactEmail,
    defaults: {
      currency: "usd",
      responsibilities: { fees_collector: "stripe", losses_collector: "stripe" },
    },
    identity: { country: "us" },
    metadata: { tancommerce_onboarding_binding: binding(input) },
  });
  expect(create?.body).not.toContain(input.sellerSubject);
  expect(create?.body).not.toContain(input.challengeToken);
});

it("rejects unsafe scopes, request deadlines and responsibility combinations before account creation", async () => {
  for (const value of [
    { ...input, scope: { ...input.scope, account: "acct_wrong" } },
    { ...input, secretKey: "sk_live_fixture" },
    { ...input, contactEmail: "invalid" },
    { ...input, challengeToken: "not-a-challenge" },
    { ...input, requestExpiresAt: Date.now() - 1 },
    { ...input, requestExpiresAt: Date.now() + 960_000 },
    { ...input, dashboard: "express" as const, feesCollector: "stripe" as const },
    { ...input, lossesCollector: "application" as const, feesCollector: "stripe" as const },
  ]) {
    const calls = stub();
    expect(await createStripeRecipientForOnboardingOnce(value)).toEqual({ status: "not_started" });
    expect(calls.filter((call) => call.method === "POST")).toHaveLength(0);
  }
});

it("keeps creation uncertain when provider creation is accepted without matching readback", async () => {
  const calls = stub({ account: { ...account, id: "acct_other" } });
  expect(await createStripeRecipientForOnboardingOnce(input)).toEqual({ status: "unknown" });
  expect(calls.filter((call) => call.method === "POST")).toHaveLength(1);
});

it("reuses the same provider idempotency key after an uncertain create result", async () => {
  const calls = stub({ failCreate: true });
  expect(await createStripeRecipientForOnboardingOnce(input)).toEqual({ status: "unknown" });
  expect(await createStripeRecipientForOnboardingOnce(input)).toEqual({ status: "unknown" });
  const posts = calls.filter((call) => call.method === "POST");
  expect(posts).toHaveLength(2);
  expect(posts[0]?.idempotency).toMatch(/^tancommerce-recipient-[a-f0-9]{64}$/);
  expect(posts[0]?.idempotency).toBe(posts[1]?.idempotency);
});

it("returns provider-authenticated binding evidence only for the selected seller and recipient", async () => {
  stub();
  expect(
    await verifyStripeRecipientOnboardingEvidence({
      scope: input.scope,
      secretKey: input.secretKey,
      sellerSubject: input.sellerSubject,
      challengeToken: input.challengeToken,
      accountRequestId: input.accountRequestId,
      country: input.country,
      currency: input.currency,
      recipientId: "acct_seller",
    }),
  ).toMatchObject({
    providerAccountRef: "acct_seller",
    country: "US",
    currency: "USD",
    proofId: expect.stringMatching(/^stripe-v2-recipient-[a-f0-9]{64}$/),
  });
  for (const value of [
    { sellerSubject: "different-seller", challengeToken: input.challengeToken },
    { sellerSubject: input.sellerSubject, challengeToken: "c".repeat(64) },
  ]) {
    expect(
      await verifyStripeRecipientOnboardingEvidence({
        scope: input.scope,
        secretKey: input.secretKey,
        ...value,
        accountRequestId: input.accountRequestId,
        country: input.country,
        currency: input.currency,
        recipientId: "acct_seller",
      }),
    ).toBeNull();
  }
});
