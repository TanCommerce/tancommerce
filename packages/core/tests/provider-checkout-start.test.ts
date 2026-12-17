import { expect, it, vi } from "vite-plus/test";
import { commitDocument, getAs } from "@tanstack/cms-core/server";
import { createScopedPaymentProviderRegistry } from "../src/payment-provider/registry.ts";
import {
  providerCheckoutIdentityKey,
  providerCheckoutReference,
  startProviderCheckout,
} from "../src/provider-checkout-start.ts";
import {
  confirmShopper,
  context,
  owner,
  otherShopper,
  op,
  setItem,
  start,
  stripeFixture,
} from "./checkout-fixture.ts";

const scope = { marketplace: "shop", account: "merchant", environment: "test" } as const;
const requirements = {
  style: "hosted",
  currency: "USD",
  paymentMethods: [],
  features: [],
} as const;

it("derives a stable Flutterwave v4 reference within its documented limit and account scope", () => {
  const checkout = `checkout-${"a".repeat(64)}`;
  const first = providerCheckoutReference("flutterwave", scope, checkout);
  expect(first).toMatch(/^flw-[a-f0-9]{38}$/);
  expect(providerCheckoutReference("flutterwave", scope, checkout)).toBe(first);
  expect(
    providerCheckoutReference("flutterwave", { ...scope, marketplace: "other" }, checkout),
  ).not.toBe(first);
  expect(
    providerCheckoutReference("flutterwave", { ...scope, environment: "live" }, checkout),
  ).not.toBe(first);
  expect(providerCheckoutReference("flutterwave", scope, `checkout-${"b".repeat(64)}`)).not.toBe(
    first,
  );
  expect(providerCheckoutReference("paystack", scope, checkout)).toBe(`tc-${checkout}`);
});

it("rejects a restricted coupon email before initializing a hosted provider checkout", async () => {
  await commitDocument("coupon", "provider-email-restricted", {
    code: "PROVIDER-EMAIL-RESTRICTED",
    status: "active",
    discountType: "percent",
    amount: 1000,
    allowedBillingEmails: [{ email: "buyer@example.com" }],
    published: false,
  });
  await setItem(owner, "sand", 1);
  expect(
    (
      await op("tancommerceApplyCoupon", {
        token: owner,
        method: "POST",
        input: { code: "PROVIDER-EMAIL-RESTRICTED" },
      })
    ).status,
  ).toBe(200);
  const attempt = await confirmShopper(owner);
  const initialize = vi.fn(async () => ({
    provider: "fixture",
    url: "https://checkout.example/session",
    sessionId: "restricted-session",
  }));
  const options = gateway(initialize);

  await expect(
    startProviderCheckout("tancommerce", "shopper:first", attempt.id, options, "other@example.com"),
  ).rejects.toThrow("This coupon could not be applied to your cart.");
  expect(initialize).not.toHaveBeenCalled();
  expect(
    (await getAs(context, { collection: "checkout_attempt", id: attempt.id }))?.doc,
  ).toMatchObject({ providerAttempt: {}, providerIdentity: {} });

  await expect(
    startProviderCheckout("tancommerce", "shopper:first", attempt.id, options, "buyer@example.com"),
  ).resolves.toMatchObject({ status: "ready", checkoutId: attempt.id });
  expect(initialize).toHaveBeenCalledOnce();
}, 30_000);

it("uniquely claims a provider session across attempts and leaves a colliding claim unresolved", async () => {
  await setItem(owner, "sand", 1);
  await setItem(otherShopper, "sand", 1);
  const firstAttempt = await confirmShopper(owner);
  const secondAttempt = await confirmShopper(otherShopper);
  const initialize = vi.fn(async () => ({
    provider: "fixture",
    url: "https://checkout.example/session",
    sessionId: "session-shared",
  }));
  const options = gateway(initialize);

  const first = await startProviderCheckout(
    "tancommerce",
    "shopper:first",
    firstAttempt.id,
    options,
    "buyer@example.com",
  );
  expect(first).toMatchObject({ status: "ready", checkoutId: firstAttempt.id });

  await expect(
    startProviderCheckout(
      "tancommerce",
      "shopper:second",
      secondAttempt.id,
      options,
      "buyer@example.com",
    ),
  ).rejects.toThrow();

  const firstRow = await getAs(context, {
    collection: "checkout_attempt",
    id: firstAttempt.id,
  });
  const secondRow = await getAs(context, {
    collection: "checkout_attempt",
    id: secondAttempt.id,
  });
  expect(firstRow?.doc.providerSessionKey).toBe(
    providerCheckoutIdentityKey("fixture", scope, "session-shared", "session"),
  );
  expect(secondRow?.doc.providerSessionKey).toBeFalsy();
  expect(secondRow?.doc.providerAttempt).toMatchObject({ state: "dispatching" });
  expect(
    await startProviderCheckout(
      "tancommerce",
      "shopper:second",
      secondAttempt.id,
      options,
      "buyer@example.com",
    ),
  ).toMatchObject({ status: "unknown", checkoutId: secondAttempt.id });
  expect(initialize).toHaveBeenCalledTimes(2);
});

function gateway(
  initialize: (input: {
    amount: { amount: number; currency: string };
    idempotencyKey?: string;
  }) => Promise<{ provider: string; url: string; sessionId: string }>,
) {
  const registry = createScopedPaymentProviderRegistry();
  registry.register(scope, {
    id: "fixture",
    label: "Fixture",
    scope,
    capabilities: { hostedCheckout: true },
    checkoutSupport: { currencies: ["USD"], paymentMethods: [], features: [] },
    initHostedCheckout: initialize,
    async verifyWebhook() {
      return null;
    },
  });
  return {
    registry,
    scope,
    providerId: "fixture",
    requirements,
    successUrl: "https://shop.example/return",
    cancelUrl: "https://shop.example/cancel",
  };
}

it("records intent before one provider call and returns the same stored checkout to its owner", async () => {
  await setItem(owner, "sand", 1);
  const attempt = await confirmShopper(owner);
  const initialize = vi.fn(
    async (input: { amount: { amount: number; currency: string }; idempotencyKey?: string }) => ({
      provider: "fixture",
      url: "https://checkout.example/session",
      sessionId: input.idempotencyKey ? "session-1" : "missing",
    }),
  );
  const options = gateway(initialize);
  const first = await startProviderCheckout(
    "tancommerce",
    "shopper:first",
    attempt.id,
    options,
    "buyer@example.com",
  );
  expect(first).toEqual({
    status: "ready",
    checkoutId: attempt.id,
    url: "https://checkout.example/session",
  });
  expect(
    await startProviderCheckout(
      "tancommerce",
      "shopper:first",
      attempt.id,
      options,
      "buyer@example.com",
    ),
  ).toEqual(first);
  expect(initialize).toHaveBeenCalledOnce();
  expect(initialize.mock.calls[0][0]).toMatchObject({
    amount: { amount: 2300, currency: "USD" },
    idempotencyKey: `tc-${attempt.id}`,
  });
  await expect(
    startProviderCheckout(
      "tancommerce",
      "shopper:second",
      attempt.id,
      options,
      "buyer@example.com",
    ),
  ).rejects.toThrow();
  const stripe = stripeFixture();
  expect((await start(owner, attempt.id)).status).not.toBe(200);
  expect(stripe.creates).toHaveLength(0);
  const row = await getAs(context, { collection: "checkout_attempt", id: attempt.id });
  if (!row) {
    throw new Error("Missing checkout");
  }
  await commitDocument(
    "checkout_attempt",
    attempt.id,
    {
      ...row.doc,
      providerIdentity: {
        provider: "fixture",
        account: "other",
        environment: "test",
        reference: `tc-${attempt.id}`,
        session: "session-1",
      },
    },
    { ctx: context },
  );
  await expect(
    startProviderCheckout("tancommerce", "shopper:first", attempt.id, options, "buyer@example.com"),
  ).rejects.toThrow("identity");
}, 20_000);

it("keeps a lost provider response unknown and does not submit another payment", async () => {
  await setItem(owner, "sand", 1);
  const attempt = await confirmShopper(owner);
  const initialize = vi.fn(async () => {
    throw new Error("network timeout");
  });
  const options = gateway(initialize);
  expect(
    await startProviderCheckout(
      "tancommerce",
      "shopper:first",
      attempt.id,
      options,
      "buyer@example.com",
    ),
  ).toMatchObject({ status: "unknown" });
  expect(
    await startProviderCheckout(
      "tancommerce",
      "shopper:first",
      attempt.id,
      options,
      "buyer@example.com",
    ),
  ).toMatchObject({ status: "unknown" });
  expect(initialize).toHaveBeenCalledOnce();
}, 20_000);

it("does not submit a second provider request while the first is in flight", async () => {
  await setItem(owner, "sand", 1);
  const attempt = await confirmShopper(owner);
  let release: ((value: { provider: string; url: string; sessionId: string }) => void) | undefined;
  let begun: (() => void) | undefined;
  const started = new Promise<void>((resolve) => {
    begun = resolve;
  });
  const initialize = vi.fn(
    () =>
      new Promise<{ provider: string; url: string; sessionId: string }>((resolve) => {
        release = resolve;
        begun?.();
      }),
  );
  const options = gateway(initialize);
  const first = startProviderCheckout(
    "tancommerce",
    "shopper:first",
    attempt.id,
    options,
    "buyer@example.com",
  );
  await started;
  expect(
    await startProviderCheckout(
      "tancommerce",
      "shopper:first",
      attempt.id,
      options,
      "buyer@example.com",
    ),
  ).toMatchObject({ status: "unknown" });
  release?.({
    provider: "fixture",
    url: "https://checkout.example/session",
    sessionId: "session-1",
  });
  expect(await first).toMatchObject({ status: "ready" });
  expect(initialize).toHaveBeenCalledOnce();
}, 20_000);

it.skipIf(!process.env.TANCOMMERCE_TEST_POSTGRES_URL)(
  "serializes duplicate provider-session claims across PostgreSQL connections",
  async () => {
    await setItem(owner, "sand", 1);
    await setItem(otherShopper, "sand", 1);
    const firstAttempt = await confirmShopper(owner);
    const secondAttempt = await confirmShopper(otherShopper);
    const releases: Array<(value: { provider: string; url: string; sessionId: string }) => void> =
      [];
    let releaseBoth: (() => void) | undefined;
    const bothSubmitted = new Promise<void>((resolve) => {
      releaseBoth = resolve;
    });
    const initialize = vi.fn(
      () =>
        new Promise<{ provider: string; url: string; sessionId: string }>((resolve) => {
          releases.push(resolve);
          if (releases.length === 2) {
            releaseBoth?.();
          }
        }),
    );
    const options = gateway(initialize);
    const first = startProviderCheckout(
      "tancommerce",
      "shopper:first",
      firstAttempt.id,
      options,
      "buyer@example.com",
    );
    const second = startProviderCheckout(
      "tancommerce",
      "shopper:second",
      secondAttempt.id,
      options,
      "buyer@example.com",
    );
    await bothSubmitted;
    for (const release of releases) {
      release({
        provider: "fixture",
        url: "https://checkout.example/session",
        sessionId: "session-cross-connection",
      });
    }
    const results = await Promise.allSettled([first, second]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
    expect(initialize).toHaveBeenCalledTimes(2);

    const rows = await Promise.all(
      [firstAttempt.id, secondAttempt.id].map((id) =>
        getAs(context, { collection: "checkout_attempt", id }),
      ),
    );
    const providerState = (row: (typeof rows)[number]) => {
      const attempt = row?.doc.providerAttempt;
      return attempt && typeof attempt === "object" && !Array.isArray(attempt)
        ? attempt.state
        : undefined;
    };
    expect(rows.filter((row) => row?.doc.providerSessionKey)).toHaveLength(1);
    expect(rows.filter((row) => providerState(row) === "ready")).toHaveLength(1);
    expect(rows.filter((row) => providerState(row) === "dispatching")).toHaveLength(1);
  },
  60_000,
);
