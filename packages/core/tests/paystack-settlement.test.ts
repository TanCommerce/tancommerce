import { commitDocument, getAs, listAs, publicContext } from "@tanstack/cms-core/server";
import type { CmsOpContext } from "@tanstack/cms-core";
import { expect, it, vi } from "vite-plus/test";
import { createPaystackHostedClient } from "../../paystack/src/index.ts";
import { createScopedPaymentProviderRegistry } from "../src/payment-provider/registry.ts";
import { startProviderCheckout } from "../src/provider-checkout-start.ts";
import { reconcileProviderCheckout } from "../src/provider-checkout-settlement.ts";
import { retryFulfillment } from "../src/checkout-settlement.ts";
import {
  readPaymentException,
  recoverPaymentExceptionNotifications,
} from "../src/payment-exception.ts";
import { paymentExceptionOps } from "../src/payment-exception-ops.ts";
import { confirmShopper, context, owner, setItem, writeVariant } from "./checkout-fixture.ts";

async function setup() {
  await setItem(owner, "sand", 1);
  const attempt = await confirmShopper(owner);
  const scope = { marketplace: "shop", account: "merchant", environment: "test" } as const;
  let receivedAmount = 2300;
  const fetcher = vi.fn(async (url: string | Request | URL) => {
    const path = new URL(typeof url === "string" ? url : "url" in url ? url.url : url.href)
      .pathname;
    if (path.endsWith("/initialize")) {
      return Response.json({
        status: true,
        data: {
          reference: `tc-${attempt.id}`,
          authorization_url: "https://checkout.paystack.com/session",
          access_code: `session-${attempt.id}`,
        },
      });
    }
    return Response.json({
      status: true,
      data: {
        id: 123,
        status: "success",
        reference: `tc-${attempt.id}`,
        amount: receivedAmount,
        currency: "USD",
        domain: "test",
      },
    });
  });
  const client = createPaystackHostedClient({
    scope,
    apiKey: "sk_test_fixture",
    allowedCallbackOrigins: ["https://shop.example"],
    fetch: fetcher,
  });
  const registry = createScopedPaymentProviderRegistry();
  registry.register(scope, {
    id: "paystack",
    label: "Paystack",
    scope,
    capabilities: { hostedCheckout: true },
    checkoutSupport: { currencies: ["USD"], paymentMethods: [], features: [] },
    initHostedCheckout: client.initialize,
    async verifyWebhook() {
      return null;
    },
  });
  const options = {
    registry,
    scope,
    providerId: "paystack",
    requirements: { style: "hosted" as const, currency: "USD", paymentMethods: [], features: [] },
    successUrl: "https://shop.example/return",
    cancelUrl: "https://shop.example/cancel",
  };
  await startProviderCheckout(
    "tancommerce",
    "shopper:first",
    attempt.id,
    options,
    "buyer@example.com",
  );
  return {
    attempt,
    scope,
    client,
    setAmount: (amount: number) => {
      receivedAmount = amount;
    },
  };
}

it("settles a verified Paystack payment once, even for concurrent reconciliation", async () => {
  const { attempt, scope, client } = await setup();
  const input = { checkoutId: attempt.id, providerId: "paystack", scope, verify: client.verify };
  const results = await Promise.all([
    reconcileProviderCheckout(input),
    reconcileProviderCheckout(input),
  ]);
  expect(results).toEqual(["paid", "paid"]);
  const order = await getAs(context, { collection: "order", id: attempt.id });
  expect(order?.doc).toMatchObject({
    amount: 2300,
    currency: "USD",
    placedAt: expect.any(String),
    paymentStatus: "paid",
    fulfillmentStatus: "ready",
    providerPaymentIdentity: {
      provider: "paystack",
      account: "merchant",
      environment: "test",
      paymentId: "123",
    },
  });
  expect((await getAs(context, { collection: "product_variant", id: "sand" }))?.doc.inventory).toBe(
    3,
  );
  if (!order) {
    throw new Error("Missing order");
  }
  await commitDocument("order", attempt.id, { ...order.doc, amount: 1 }, { ctx: context });
  expect(await reconcileProviderCheckout(input)).toBe("pending");
});

it("leaves a mismatched capture unresolved with no order or inventory effect", async () => {
  const { attempt, scope, client, setAmount } = await setup();
  setAmount(2299);
  expect(
    await reconcileProviderCheckout({
      checkoutId: attempt.id,
      providerId: "paystack",
      scope,
      verify: client.verify,
    }),
  ).toBe("pending");
  expect(await getAs(context, { collection: "order", id: attempt.id })).toBeNull();
  expect((await getAs(context, { collection: "product_variant", id: "sand" }))?.doc.inventory).toBe(
    4,
  );
});

async function mutatingVerifier(input: {
  reference: string;
  amount: { amount: number; currency: string };
}) {
  input.reference = "other-reference";
  return {
    status: "verified_paid" as const,
    reference: input.reference,
    paymentId: "123",
    amount: input.amount,
  };
}

it("does not let a verifier mutate the expected payment reference", async () => {
  const { attempt, scope } = await setup();
  expect(
    await reconcileProviderCheckout({
      checkoutId: attempt.id,
      providerId: "paystack",
      scope,
      verify: mutatingVerifier,
    }),
  ).toBe("pending");
  expect(await getAs(context, { collection: "order", id: attempt.id })).toBeNull();
});

it("does not settle if marketplace routing appears during provider verification", async () => {
  const { attempt, scope, client } = await setup();
  const verify: typeof client.verify = async (input) => {
    const result = await client.verify(input);
    const row = await getAs(context, { collection: "checkout_attempt", id: attempt.id });
    if (!row) {
      throw new Error("missing attempt");
    }
    await commitDocument(
      "checkout_attempt",
      attempt.id,
      { ...row.doc, marketplaceRouting: { provider: "stripe" } },
      { ctx: context },
    );
    return result;
  };
  expect(
    await reconcileProviderCheckout({
      checkoutId: attempt.id,
      providerId: "paystack",
      scope,
      verify,
    }),
  ).toBe("pending");
  expect(await getAs(context, { collection: "order", id: attempt.id })).toBeNull();
});

it("rechecks the stored provider identity after external verification", async () => {
  const { attempt, scope, client } = await setup();
  const verify: typeof client.verify = async (input) => {
    const evidence = await client.verify(input);
    const row = await getAs(context, { collection: "checkout_attempt", id: attempt.id });
    if (!row) {
      throw new Error("Missing attempt");
    }
    await commitDocument(
      "checkout_attempt",
      attempt.id,
      {
        ...row.doc,
        providerIdentity: {
          provider: "paystack",
          account: "other",
          environment: "test",
          reference: `tc-${attempt.id}`,
          session: `session-${attempt.id}`,
        },
      },
      { ctx: context },
    );
    return evidence;
  };
  await expect(
    reconcileProviderCheckout({ checkoutId: attempt.id, providerId: "paystack", scope, verify }),
  ).rejects.toThrow("identity");
  expect(await getAs(context, { collection: "order", id: attempt.id })).toBeNull();
  expect((await getAs(context, { collection: "product_variant", id: "sand" }))?.doc.inventory).toBe(
    4,
  );
});

it("does not settle the same scoped provider payment for two checkouts", async () => {
  const first = await setup();
  expect(
    await reconcileProviderCheckout({
      checkoutId: first.attempt.id,
      providerId: "paystack",
      scope: first.scope,
      verify: first.client.verify,
    }),
  ).toBe("paid");
  const second = await setup();
  await expect(
    reconcileProviderCheckout({
      checkoutId: second.attempt.id,
      providerId: "paystack",
      scope: second.scope,
      verify: second.client.verify,
    }),
  ).rejects.toThrow();
  expect(await getAs(context, { collection: "order", id: second.attempt.id })).toBeNull();
  expect((await getAs(context, { collection: "product_variant", id: "sand" }))?.doc.inventory).toBe(
    3,
  );
}, 20_000);

it("records a verified late payment without taking unavailable stock", async () => {
  const { attempt, scope, client } = await setup();
  await writeVariant("sand", { inventory: 0 });
  expect(
    await reconcileProviderCheckout({
      checkoutId: attempt.id,
      providerId: "paystack",
      scope,
      verify: client.verify,
    }),
  ).toBe("paid");
  expect((await getAs(context, { collection: "order", id: attempt.id }))?.doc).toMatchObject({
    paymentStatus: "paid",
    fulfillmentStatus: "exception",
  });
  await expect(
    readPaymentException({ orderId: attempt.id, authorize: async () => false }),
  ).rejects.toThrow("not found");
  expect(
    await readPaymentException({ orderId: attempt.id, authorize: async () => true }),
  ).toMatchObject({
    orderId: attempt.id,
    provider: "paystack",
    kind: "paid_stock_unavailable",
    status: "open",
    notification: "not_configured",
  });
  const staffContext: CmsOpContext = {
    actor: "api",
    request: new Request("https://shop.example"),
    access: publicContext(),
    session: {
      isAuthenticated: true,
      isAdmin: true,
      role: "admin",
      user: { id: "staff" },
      permissions: [],
    },
  };
  const allowed = paymentExceptionOps({ authorize: async () => true })[0];
  const denied = paymentExceptionOps({ authorize: async () => false })[0];
  await expect(denied.run({ orderId: attempt.id }, staffContext)).rejects.toThrow("not found");
  await expect(
    allowed.run(
      { orderId: attempt.id },
      { ...staffContext, session: { ...staffContext.session, isAuthenticated: false } },
    ),
  ).rejects.toThrow("access");
  expect(await allowed.run({ orderId: attempt.id }, staffContext)).toMatchObject({
    kind: "paid_stock_unavailable",
  });
  const listAuthorizedOrders = async () => ({ orderIds: [attempt.id], nextCursor: null });
  const [, listAllowed] = paymentExceptionOps({
    authorize: async () => true,
    listAuthorizedOrders,
  });
  const [, listDenied] = paymentExceptionOps({
    authorize: async () => false,
    listAuthorizedOrders,
  });
  expect(await listAllowed.run({}, staffContext)).toMatchObject({
    items: [{ orderId: attempt.id }],
  });
  expect(await listDenied.run({}, staffContext)).toEqual({ items: [], nextCursor: null });
  expect((await listAs(publicContext(), { collection: "payment_exception" })).items).toHaveLength(
    0,
  );
  expect((await listAs(context, { collection: "payment_exception" })).items).toHaveLength(1);
  let now = Date.now();
  const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
  const notify = vi.fn(
    async (_input: {
      idempotencyKey: string;
      orderId: string;
      provider: string;
      kind: "paid_stock_unavailable";
      stage: "initial" | "escalation";
    }) => {},
  );
  notify.mockRejectedValueOnce(new Error("private endpoint token"));
  const worker = {
    authorize: async () => true,
    notify,
    alertAfterMs: 0,
    escalateAfterMs: 60_000,
    repeatMs: 60_000,
  };
  expect(
    await recoverPaymentExceptionNotifications({ ...worker, authorize: async () => false }),
  ).toMatchObject({ items: [] });
  expect(await recoverPaymentExceptionNotifications({ authorize: async () => true })).toMatchObject(
    { items: [{ status: "not_configured" }] },
  );
  expect(await recoverPaymentExceptionNotifications(worker)).toMatchObject({
    items: [{ status: "retry" }],
  });
  const failedView = await listAllowed.run({}, staffContext);
  expect(failedView).toMatchObject({ items: [{ notification: "failed" }] });
  expect(JSON.stringify(failedView)).not.toContain("private endpoint token");
  expect(JSON.stringify(failedView)).not.toContain("leaseHash");
  expect(await recoverPaymentExceptionNotifications(worker)).toMatchObject({ items: [] });
  now += 30_001;
  expect(await recoverPaymentExceptionNotifications(worker)).toMatchObject({
    items: [{ status: "delivered" }],
  });
  expect(notify.mock.calls[0][0].idempotencyKey).toBe(notify.mock.calls[1][0].idempotencyKey);
  now += 60_000;
  expect(await recoverPaymentExceptionNotifications(worker)).toMatchObject({
    items: [{ status: "delivered" }],
  });
  expect(notify.mock.calls[2][0]).toMatchObject({ stage: "escalation", orderId: attempt.id });
  expect(notify.mock.calls[2][0].idempotencyKey).not.toBe(notify.mock.calls[1][0].idempotencyKey);
  now += 60_000;
  expect(await recoverPaymentExceptionNotifications(worker)).toMatchObject({
    items: [{ status: "delivered" }],
  });
  expect(notify.mock.calls[3][0].idempotencyKey).not.toBe(notify.mock.calls[2][0].idempotencyKey);
  expect(await recoverPaymentExceptionNotifications({ authorize: async () => true })).toMatchObject(
    {
      items: [{ status: "not_configured" }],
    },
  );
  expect(await allowed.run({ orderId: attempt.id }, staffContext)).toMatchObject({
    notification: "not_configured",
  });
  const [, , acknowledge] = paymentExceptionOps({
    authorize: async ({ action }) => action === "acknowledge",
  });
  const [, , acknowledgeDenied] = paymentExceptionOps({ authorize: async () => false });
  await expect(acknowledgeDenied.run({ orderId: attempt.id }, staffContext)).rejects.toThrow(
    "not found",
  );
  await expect(
    acknowledge.run(
      { orderId: attempt.id },
      { ...staffContext, session: { ...staffContext.session, isAuthenticated: false } },
    ),
  ).rejects.toThrow("access");
  const acknowledged = await acknowledge.run({ orderId: attempt.id }, staffContext);
  expect(acknowledged).toMatchObject({
    status: "open",
    acknowledgement: { actor: "staff", at: now },
  });
  expect(await acknowledge.run({ orderId: attempt.id }, staffContext)).toEqual(acknowledged);
  now += 60_000;
  expect(await recoverPaymentExceptionNotifications(worker)).toEqual({
    items: [],
    nextCursor: null,
  });
  expect(notify).toHaveBeenCalledTimes(4);
  clock.mockRestore();
  expect(
    await reconcileProviderCheckout({
      checkoutId: attempt.id,
      providerId: "paystack",
      scope,
      verify: client.verify,
    }),
  ).toBe("paid");
  expect((await getAs(context, { collection: "product_variant", id: "sand" }))?.doc.inventory).toBe(
    0,
  );
  await writeVariant("sand", { inventory: 1 });
  expect(await retryFulfillment(attempt.id)).toBe("ready");
  expect(
    await readPaymentException({ orderId: attempt.id, authorize: async () => true }),
  ).toMatchObject({
    status: "resolved",
    resolvedAt: expect.any(Number),
    notification: "not_configured",
  });
  expect(await recoverPaymentExceptionNotifications(worker)).toEqual({
    items: [],
    nextCursor: null,
  });
  expect(notify).toHaveBeenCalledTimes(4);
});
