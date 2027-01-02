import { createCmsApiHandler } from "@tanstack/cms-api/http";
import { createCmsClient } from "@tanstack/cms-client";
import { commitDocument, getAs, listAs, publicContext } from "@tanstack/cms-core/server";
import type { CmsOpContext } from "@tanstack/cms-core";
import { expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import { createCartOps } from "../src/cart.ts";
import { createMarketplaceAllocation } from "../src/marketplace-allocation.ts";
import { createScopedPaymentProviderRegistry } from "../src/payment-provider/registry.ts";
import {
  confirmShopper,
  checkoutEvent,
  context,
  otherShopper,
  op,
  origin,
  owner,
  providerInitialize,
  providerVerify,
  stripeCheckoutConfig,
  stripeFixture,
  webhook,
  webhookSecret,
  setItem,
  writeVariant,
} from "./checkout-fixture.ts";

type RequestInput = {
  checkoutId: string;
  customerEmail?: string;
  providerId?: string;
  amount?: number;
};
const call = (
  name: string,
  token: string | undefined,
  input: RequestInput,
  requestOrigin = origin,
) => op(name, { token, input, method: "POST", requestOrigin });

function typedClient(token: string) {
  return createCmsClient({
    baseUrl: origin,
    fetch: (requestInfo, init) => {
      const request = new Request(requestInfo, init);
      const headers = new Headers(request.headers);
      headers.set("cookie", `test-session=${token}`);
      headers.set("origin", origin);
      return createCmsApiHandler()(new Request(request, { headers }));
    },
  });
}

function marketplaceContext(token: string): CmsOpContext {
  return {
    actor: "api",
    request: new Request(origin, { headers: { cookie: `test-session=${token}` } }),
    access: publicContext(),
    session: {
      isAuthenticated: false,
      isAdmin: false,
      user: null,
      role: null,
      permissions: [],
    },
  };
}

async function bindMarketplaceAllocation(checkoutId: string, routing: "payment" | "fulfillment") {
  const attempt = await getAs(context, { collection: "checkout_attempt", id: checkoutId });
  if (!attempt) {
    throw new Error("missing checkout attempt");
  }
  const { readReservation } = await import("../src/checkout-store.ts");
  const quote = readReservation(attempt.doc).quote;
  const allocation = createMarketplaceAllocation({
    currency: quote.currency,
    marketplaceId: "market-a",
    defaultCommissionBps: 0,
    policyRevision: "policy-1",
    feeBearer: "platform",
    routing,
    shipping: 0,
    tax: 0,
    payableAmount: quote.payableAmount ?? 0,
    lines: quote.items.map((item, index) => ({
      id: item.variantId,
      sellerId: index === 0 ? "seller-a" : "seller-b",
      quantity: item.quantity,
      unitAmount: 2300,
    })),
    discounts: [],
  });
  await commitDocument(
    "checkout_attempt",
    checkoutId,
    { ...attempt.doc, marketplaceEnabled: true, marketplaceAllocation: allocation },
    { ctx: context },
  );
}

it("starts and settles a provider payment using the server-selected account and verified price", async () => {
  const product = await getAs(context, { collection: "product", id: "mug" });
  if (!product) {
    throw new Error("The fixture product is missing.");
  }
  await commitDocument(
    "product",
    "mug",
    { ...product.doc, costCents: 450 },
    { ctx: context, expectedRevision: z.int().positive().parse(product.doc._revision) },
  );
  await setItem(owner, "sand", 1);
  const checkout = await confirmShopper(owner, "Handle with care");
  const input = { checkoutId: checkout.id, customerEmail: "buyer@example.com" };
  const first = await typedClient(owner).call("tancommerceStartProviderCheckout", input);
  expect(first).toMatchObject({
    status: "ready",
    checkoutId: checkout.id,
    url: "https://checkout.example/session",
  });
  expect(providerInitialize).toHaveBeenCalledOnce();
  expect(providerInitialize.mock.calls[0]?.[0].amount).toEqual({ amount: 2300, currency: "USD" });
  const retry = await call("tancommerceStartProviderCheckout", owner, input);
  expect(retry.status).toBe(200);
  expect(await retry.json()).toMatchObject({ result: first });
  expect(providerInitialize).toHaveBeenCalledOnce();
  expect(
    await typedClient(owner).call("tancommerceReconcileProviderCheckout", {
      checkoutId: checkout.id,
    }),
  ).toMatchObject({ status: "paid" });
  const response = await call("tancommerceReconcileProviderCheckout", owner, {
    checkoutId: checkout.id,
  });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ result: { status: "paid" } });
  expect((await listAs(context, { collection: "cart" })).items).toMatchObject([
    { doc: { items: [] } },
  ]);
  const order = await getAs(context, { collection: "order", id: checkout.id });
  expect(order?.doc).toMatchObject({
    amount: 2300,
    currency: "USD",
    customerNote: "Handle with care",
    paymentStatus: "paid",
    paidAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
    items: [{ variantId: "sand", unitCostAmount: 450 }],
    providerPaymentIdentity: {
      provider: "fixture",
      account: "merchant",
      environment: "test",
      paymentId: "payment-123",
    },
  });
  expect(
    (await call("tancommerceReconcileProviderCheckout", owner, { checkoutId: checkout.id })).status,
  ).toBe(200);
}, 20_000);

it("settles a verified provider order with its configured managed-stock backorder quantity", async () => {
  await writeVariant("sand", { inventory: 1, backorders: "notify" });
  expect((await setItem(owner, "sand", 3)).status).toBe(200);
  const checkout = await confirmShopper(owner);
  expect(
    (
      await call("tancommerceStartProviderCheckout", owner, {
        checkoutId: checkout.id,
        customerEmail: "buyer@example.com",
      })
    ).status,
  ).toBe(200);

  const reconciled = await call("tancommerceReconcileProviderCheckout", owner, {
    checkoutId: checkout.id,
  });
  expect(await reconciled.json()).toMatchObject({ result: { status: "paid" } });
  expect(await getAs(context, { collection: "order", id: checkout.id })).toMatchObject({
    doc: { items: [{ variantId: "sand", quantity: 3, backorderedQuantity: 2 }] },
  });
  expect((await getAs(context, { collection: "product_variant", id: "sand" }))?.doc.inventory).toBe(
    0,
  );
}, 20_000);

it("rejects another shopper, caller-selected provider or amount, and cross-origin mutation", async () => {
  await setItem(owner, "sand", 1);
  const checkout = await confirmShopper(owner);
  const input = { checkoutId: checkout.id, customerEmail: "buyer@example.com" };
  expect((await call("tancommerceStartProviderCheckout", otherShopper, input)).status).not.toBe(
    200,
  );
  expect(
    (
      await call("tancommerceStartProviderCheckout", owner, {
        ...input,
        providerId: "other",
        amount: 1,
      })
    ).status,
  ).not.toBe(200);
  expect(
    (await call("tancommerceStartProviderCheckout", owner, input, "https://attacker.example"))
      .status,
  ).not.toBe(200);
  expect(
    (await call("tancommerceReconcileProviderCheckout", otherShopper, { checkoutId: checkout.id }))
      .status,
  ).not.toBe(200);
  expect(providerInitialize).not.toHaveBeenCalled();
  expect(providerVerify).not.toHaveBeenCalled();
}, 20_000);

it("does not turn a failed or mismatched provider observation into a paid order", async () => {
  await setItem(owner, "sand", 1);
  const checkout = await confirmShopper(owner);
  expect(
    (
      await call("tancommerceStartProviderCheckout", owner, {
        checkoutId: checkout.id,
        customerEmail: "buyer@example.com",
      })
    ).status,
  ).toBe(200);
  providerVerify.mockImplementation(async (value) => ({
    status: "verified_paid",
    reference: value.reference,
    paymentId: "payment-123",
    amount: { amount: 1, currency: value.amount.currency },
  }));
  const response = await call("tancommerceReconcileProviderCheckout", owner, {
    checkoutId: checkout.id,
  });
  expect(
    z.object({ result: z.object({ status: z.string() }) }).parse(await response.json()).result
      .status,
  ).toBe("pending");
  expect(await getAs(context, { collection: "order", id: checkout.id })).toBeNull();
}, 20_000);

it("keeps a lost initiation response unknown without issuing another charge", async () => {
  await setItem(owner, "sand", 1);
  const checkout = await confirmShopper(owner);
  providerInitialize.mockRejectedValue(new Error("secret-not-for-client"));
  providerVerify.mockResolvedValue({ status: "unresolved" });
  const input = { checkoutId: checkout.id, customerEmail: "buyer@example.com" };
  const response = await call("tancommerceStartProviderCheckout", owner, input);
  const raw = await response.text();
  expect(raw).not.toContain("secret-not-for-client");
  expect(JSON.parse(raw)).toMatchObject({ result: { status: "unknown" } });
  expect(await (await call("tancommerceStartProviderCheckout", owner, input)).json()).toMatchObject(
    { result: { status: "unknown" } },
  );
  expect(providerInitialize).toHaveBeenCalledOnce();
  expect(
    await (
      await call("tancommerceReconcileProviderCheckout", owner, { checkoutId: checkout.id })
    ).json(),
  ).toMatchObject({ result: { status: "pending" } });
  expect(await getAs(context, { collection: "order", id: checkout.id })).toBeNull();
}, 20_000);

it("does not expose provider operations without configuration or to MCP", async () => {
  expect(
    createCartOps("tancommerce", () => null, true).some(
      (operation) => operation.name === "tancommerceStartProviderCheckout",
    ),
  ).toBe(false);
  const { providerCheckoutOps } = await import("../src/provider-checkout-ops.ts");
  const { providerCheckoutConfig } = await import("./checkout-fixture.ts");
  const operations = providerCheckoutOps(
    "tancommerce",
    () => "shopper:first",
    providerCheckoutConfig,
  );
  const ctx: CmsOpContext = {
    actor: "mcp",
    request: new Request(origin),
    access: publicContext(),
    session: {
      isAuthenticated: true,
      isAdmin: true,
      role: "admin",
      user: { id: "admin" },
      permissions: [],
    },
  };
  await expect(
    operations[1].run(
      { checkoutId: `checkout-${"a".repeat(64)}`, customerEmail: "buyer@example.com" },
      ctx,
    ),
  ).rejects.toThrow("shopper");
  expect(providerInitialize).not.toHaveBeenCalled();
});

it("lists only host-approved provider choices and reconciles the selected scoped route", async () => {
  await setItem(owner, "sand", 1);
  const checkout = await confirmShopper(owner);
  const storedAttempt = await getAs(context, { collection: "checkout_attempt", id: checkout.id });
  expect(storedAttempt?.doc.cartKey).toBeTruthy();
  const { cartId } = await import("../src/cart-store.ts");
  expect(storedAttempt?.doc.cartKey).toBe(cartId("tancommerce", "shopper:first"));
  const { providerCheckoutOps } = await import("../src/provider-checkout-ops.ts");
  const { providerCheckoutConfig } = await import("./checkout-fixture.ts");
  const alternateInitialize = vi.fn(async (input: { idempotencyKey?: string }) => ({
    provider: "fixture-alt",
    url: "https://checkout.example/alternate",
    sessionId: input.idempotencyKey ?? "alternate-session",
  }));
  providerCheckoutConfig.registry.register(providerCheckoutConfig.scope, {
    id: "fixture-alt",
    label: "Alternate gateway",
    scope: providerCheckoutConfig.scope,
    capabilities: { hostedCheckout: true },
    checkoutSupport: { currencies: ["USD"], paymentMethods: [], features: [] },
    initHostedCheckout: alternateInitialize,
    verifyWebhook: async () => null,
  });
  const alternateRoute = {
    ...providerCheckoutConfig,
    providerId: "fixture-alt",
    verify: providerVerify,
  };
  const operations = providerCheckoutOps("tancommerce", () => "shopper:first", {
    ...providerCheckoutConfig,
    alternatives: [alternateRoute],
  });
  const ctx: CmsOpContext = {
    actor: "api",
    request: new Request(origin),
    access: publicContext(),
    session: {
      isAuthenticated: false,
      isAdmin: false,
      user: null,
      role: null,
      permissions: [],
    },
  };

  await expect(operations[0].run({ checkoutId: checkout.id }, ctx)).resolves.toEqual([
    {
      id: "fixture",
      label: "Fixture",
      currency: "USD",
      style: "hosted",
      paymentMethods: [],
      features: [],
      marketplace: null,
    },
    {
      id: "fixture-alt",
      label: "Alternate gateway",
      currency: "USD",
      style: "hosted",
      paymentMethods: [],
      features: [],
      marketplace: null,
    },
  ]);
  await expect(
    operations[1].run(
      {
        checkoutId: checkout.id,
        customerEmail: "buyer@example.com",
        providerId: "not-configured",
      },
      ctx,
    ),
  ).rejects.toThrow("Select an available payment provider");
  await expect(
    operations[1].run({ checkoutId: checkout.id, customerEmail: "buyer@example.com" }, ctx),
  ).rejects.toThrow("Select an available payment provider");
  expect(alternateInitialize).not.toHaveBeenCalled();

  await expect(
    operations[1].run(
      {
        checkoutId: checkout.id,
        customerEmail: "buyer@example.com",
        providerId: "fixture-alt",
      },
      ctx,
    ),
  ).resolves.toMatchObject({ status: "ready", url: "https://checkout.example/alternate" });
  expect(alternateInitialize).toHaveBeenCalledOnce();
  await expect(operations[3].run({ checkoutId: checkout.id }, ctx)).resolves.toEqual({
    status: "paid",
  });
  expect(providerVerify).toHaveBeenCalledOnce();
}, 20_000);

it("starts an owned unpaid order payment using the stored amount and is idempotent", async () => {
  await setItem(owner, "sand", 1);
  const checkout = await confirmShopper(owner);
  const attempt = await getAs(context, { collection: "checkout_attempt", id: checkout.id });
  if (!attempt) {
    throw new Error("The checkout attempt is missing.");
  }
  const { readReservation } = await import("../src/checkout-store.ts");
  const reservation = readReservation(attempt.doc);
  const amount = reservation.quote.payableAmount;
  if (amount === undefined) {
    throw new Error("The fixture checkout has no payable amount.");
  }
  await commitDocument(
    "checkout_attempt",
    checkout.id,
    { ...attempt.doc, reservationState: "consumed", paymentStatus: "pending", published: false },
    { ctx: context, expectedRevision: z.int().positive().parse(attempt.doc._revision) },
  );
  await commitDocument("order", checkout.id, {
    checkoutAttemptId: checkout.id,
    orderNumber: checkout.id,
    offlineStoreKey: "tancommerce",
    offlinePayment: {
      method: "bank_transfer",
      title: "Bank transfer",
      description: "Transfer the total",
      instructions: "Use your order number.",
      bankAccounts: [{ accountName: "Store", accountNumber: "12345", bankName: "Fixture" }],
      settingsRevision: 1,
      dueAmount: amount,
      currency: reservation.quote.currency,
    },
    amount,
    currency: reservation.quote.currency,
    pricingSnapshot: {
      currency: reservation.quote.currency,
      subtotal: reservation.quote.subtotal,
      payableAmount: amount,
    },
    customerEmail: "buyer@example.com",
    status: "on-hold",
    paymentStatus: "unpaid",
    fulfillmentStatus: "ready",
    published: false,
  });
  await writeVariant("sand", { inventory: 4 });

  const { providerCheckoutOps } = await import("../src/provider-checkout-ops.ts");
  const { providerCheckoutConfig } = await import("./checkout-fixture.ts");
  const ops = providerCheckoutOps("tancommerce", () => "shopper:first", providerCheckoutConfig);
  const pay = ops.find((candidate) => candidate.name === "tancommerceStartExistingOrderPayment");
  if (!pay) {
    throw new Error("The existing-order payment operation is missing.");
  }
  const input = { orderId: checkout.id };
  const storedOrder = await getAs(context, { collection: "order", id: checkout.id });
  if (!storedOrder) {
    throw new Error("The unpaid order is missing.");
  }
  await commitDocument(
    "order",
    checkout.id,
    {
      ...storedOrder.doc,
      amount: amount + 1,
      pricingSnapshot: {
        ...z
          .object({ currency: z.string(), subtotal: z.int(), payableAmount: z.int() })
          .passthrough()
          .parse(storedOrder.doc.pricingSnapshot),
        payableAmount: amount + 1,
      },
      published: false,
    },
    { ctx: context, expectedRevision: z.int().positive().parse(storedOrder.doc._revision) },
  );
  await expect(pay.run(input, marketplaceContext(owner))).rejects.toThrow(
    "This order is not eligible for payment.",
  );
  expect(providerInitialize).not.toHaveBeenCalled();
  const changedOrder = await getAs(context, { collection: "order", id: checkout.id });
  if (!changedOrder) {
    throw new Error("The changed order is missing.");
  }
  await commitDocument(
    "order",
    checkout.id,
    {
      ...changedOrder.doc,
      amount,
      pricingSnapshot: {
        ...z
          .object({ currency: z.string(), subtotal: z.int(), payableAmount: z.int() })
          .passthrough()
          .parse(changedOrder.doc.pricingSnapshot),
        payableAmount: amount,
      },
      published: false,
    },
    { ctx: context, expectedRevision: z.int().positive().parse(changedOrder.doc._revision) },
  );
  await expect(pay.run(input, marketplaceContext(owner))).resolves.toMatchObject({
    status: "ready",
    checkoutId: checkout.id,
    url: "https://checkout.example/session",
  });
  await expect(pay.run(input, marketplaceContext(owner))).resolves.toMatchObject({
    status: "ready",
    checkoutId: checkout.id,
    url: "https://checkout.example/session",
  });
  expect(providerInitialize).toHaveBeenCalledOnce();
  expect(providerInitialize.mock.calls[0]?.[0].amount).toEqual({
    amount,
    currency: reservation.quote.currency,
  });

  const reconcile = ops.find(
    (candidate) => candidate.name === "tancommerceReconcileProviderCheckout",
  );
  if (!reconcile) {
    throw new Error("The provider reconciliation operation is missing.");
  }
  await expect(
    reconcile.run({ checkoutId: checkout.id }, marketplaceContext(owner)),
  ).resolves.toEqual({
    status: "paid",
  });
  await expect(
    reconcile.run({ checkoutId: checkout.id }, marketplaceContext(owner)),
  ).resolves.toEqual({
    status: "paid",
  });
  expect(await getAs(context, { collection: "order", id: checkout.id })).toMatchObject({
    doc: { amount, paymentStatus: "paid", status: "processing" },
  });
  expect((await getAs(context, { collection: "product_variant", id: "sand" }))?.doc.inventory).toBe(
    4,
  );

  const foreignOps = providerCheckoutOps(
    "tancommerce",
    () => "shopper:second",
    providerCheckoutConfig,
  );
  const foreignPay = foreignOps.find(
    (candidate) => candidate.name === "tancommerceStartExistingOrderPayment",
  );
  if (!foreignPay) {
    throw new Error("The existing-order payment operation is missing.");
  }
  await expect(foreignPay.run(input, marketplaceContext(otherShopper))).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
  expect(providerInitialize).toHaveBeenCalledOnce();
}, 20_000);

it("lists built-in Stripe for an owned unpaid order when only stripeCheckout is configured", async () => {
  await setItem(owner, "sand", 1);
  const checkout = await confirmShopper(owner);
  const attempt = await getAs(context, { collection: "checkout_attempt", id: checkout.id });
  if (!attempt) {
    throw new Error("The checkout attempt is missing.");
  }
  const { readReservation } = await import("../src/checkout-store.ts");
  const reservation = readReservation(attempt.doc);
  const amount = reservation.quote.payableAmount;
  if (amount === undefined) {
    throw new Error("The fixture checkout has no payable amount.");
  }
  await commitDocument(
    "checkout_attempt",
    checkout.id,
    { ...attempt.doc, reservationState: "consumed", paymentStatus: "pending", published: false },
    { ctx: context, expectedRevision: z.int().positive().parse(attempt.doc._revision) },
  );
  await commitDocument("order", checkout.id, {
    checkoutAttemptId: checkout.id,
    orderNumber: checkout.id,
    offlineStoreKey: "tancommerce",
    offlinePayment: {
      method: "bank_transfer",
      title: "Bank transfer",
      description: "Transfer the total",
      instructions: "Use your order number.",
      bankAccounts: [{ accountName: "Store", accountNumber: "12345", bankName: "Fixture" }],
      settingsRevision: 1,
      dueAmount: amount,
      currency: reservation.quote.currency,
    },
    amount,
    currency: reservation.quote.currency,
    pricingSnapshot: {
      currency: reservation.quote.currency,
      subtotal: reservation.quote.subtotal,
      payableAmount: amount,
    },
    customerEmail: "buyer@example.com",
    status: "on-hold",
    paymentStatus: "unpaid",
    fulfillmentStatus: "ready",
    published: false,
  });
  const stripe = stripeFixture();

  const cartOperationNames = createCartOps(
    "tancommerce",
    () => "shopper:first",
    true,
    stripeCheckoutConfig,
  ).map((operation) => operation.name);
  expect(cartOperationNames).toContain("tancommerceListPaymentProviders");
  expect(cartOperationNames).toContain("tancommerceStartExistingOrderPayment");

  const { providerCheckoutOps } = await import("../src/provider-checkout-ops.ts");
  const ops = providerCheckoutOps(
    "tancommerce",
    (request) => {
      const cookie = request.headers.get("cookie");
      return cookie === `test-session=${owner}`
        ? "shopper:first"
        : cookie === `test-session=${otherShopper}`
          ? "shopper:second"
          : null;
    },
    undefined,
    undefined,
    stripeCheckoutConfig,
  );
  const list = ops.find((candidate) => candidate.name === "tancommerceListPaymentProviders");
  if (!list) {
    throw new Error("The payment provider listing operation is missing.");
  }
  await expect(list.run({ checkoutId: checkout.id }, marketplaceContext(owner))).resolves.toEqual([
    {
      id: "stripe",
      label: "Stripe",
      currency: reservation.quote.currency,
      style: "hosted",
      paymentMethods: ["card"],
      features: [],
      marketplace: null,
    },
  ]);
  const pay = ops.find((candidate) => candidate.name === "tancommerceStartExistingOrderPayment");
  if (!pay) {
    throw new Error("The existing-order payment operation is missing.");
  }
  stripe.settings.loseResponse = true;
  await expect(
    pay.run({ orderId: checkout.id, providerId: "stripe" }, marketplaceContext(owner)),
  ).rejects.toThrow("Stripe checkout could not be loaded. Retry this checkout.");
  expect(stripe.creates).toHaveLength(1);
  stripe.settings.loseResponse = false;
  await expect(
    pay.run({ orderId: checkout.id, providerId: "stripe" }, marketplaceContext(owner)),
  ).resolves.toMatchObject({
    status: "ready",
    checkoutId: checkout.id,
    url: "https://checkout.stripe.com/c/pay/cs_test_1",
  });
  await expect(
    pay.run({ orderId: checkout.id, providerId: "stripe" }, marketplaceContext(owner)),
  ).resolves.toMatchObject({
    status: "ready",
    checkoutId: checkout.id,
    url: "https://checkout.stripe.com/c/pay/cs_test_1",
  });
  expect(stripe.creates).toHaveLength(2);
  expect(stripe.creates[0]?.key).toBe(`tancommerce-${checkout.id}`);
  expect(stripe.creates[1]?.key).toBe(`tancommerce-${checkout.id}`);
  expect(stripe.creates[1]?.form.get("line_items[0][price_data][unit_amount]")).toBe(
    String(amount),
  );
  await expect(
    pay.run({ orderId: checkout.id, providerId: "stripe" }, marketplaceContext(otherShopper)),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
  const storedOrder = await getAs(context, { collection: "order", id: checkout.id });
  if (!storedOrder) {
    throw new Error("The unpaid order is missing.");
  }
  await commitDocument(
    "order",
    checkout.id,
    {
      ...storedOrder.doc,
      amount: amount + 1,
      pricingSnapshot: {
        ...z
          .object({ currency: z.string(), subtotal: z.int(), payableAmount: z.int() })
          .passthrough()
          .parse(storedOrder.doc.pricingSnapshot),
        payableAmount: amount + 1,
      },
      published: false,
    },
    { ctx: context, expectedRevision: z.int().positive().parse(storedOrder.doc._revision) },
  );
  await expect(
    pay.run({ orderId: checkout.id, providerId: "stripe" }, marketplaceContext(owner)),
  ).rejects.toThrow("This order is not eligible for payment.");
  expect(stripe.creates).toHaveLength(2);
  const changedOrder = await getAs(context, { collection: "order", id: checkout.id });
  if (!changedOrder) {
    throw new Error("The changed unpaid order is missing.");
  }
  await commitDocument(
    "order",
    checkout.id,
    {
      ...changedOrder.doc,
      amount,
      pricingSnapshot: {
        ...z
          .object({ currency: z.string(), subtotal: z.int(), payableAmount: z.int() })
          .passthrough()
          .parse(changedOrder.doc.pricingSnapshot),
        payableAmount: amount,
      },
      published: false,
    },
    { ctx: context, expectedRevision: z.int().positive().parse(changedOrder.doc._revision) },
  );
  const session = [...stripe.created.values()][0];
  if (!session) {
    throw new Error("Stripe did not create an order payment session.");
  }
  stripe.capture(session);
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", webhookSecret);
  const event = await webhook(checkoutEvent("evt_existingorderpayment", session));
  expect(event.status).toBe(204);
  expect(await getAs(context, { collection: "order", id: checkout.id })).toMatchObject({
    doc: {
      amount,
      paymentStatus: "paid",
      status: "processing",
      stripePaymentIntentId: "pi_cs_test_1",
    },
  });
  const paidOrder = await getAs(context, { collection: "order", id: checkout.id });
  expect(paidOrder?.doc).toMatchObject({ offlinePayment: null, offlineStoreKey: "" });
  expect((await getAs(context, { collection: "product_variant", id: "sand" }))?.doc.inventory).toBe(
    4,
  );
  expect((await webhook(checkoutEvent("evt_existingorderpayment", session))).status).toBe(204);
  expect((await getAs(context, { collection: "product_variant", id: "sand" }))?.doc.inventory).toBe(
    4,
  );
}, 20_000);

it("refuses to start a generic payment with an orphaned marketplace binding", async () => {
  await setItem(owner, "sand", 1);
  const checkout = await confirmShopper(owner);
  const attempt = await getAs(context, { collection: "checkout_attempt", id: checkout.id });
  if (!attempt) {
    throw new Error("missing attempt");
  }
  await commitDocument(
    "checkout_attempt",
    checkout.id,
    { ...attempt.doc, marketplaceRouting: { provider: "stripe" } },
    { ctx: context },
  );
  expect(
    (
      await call("tancommerceStartProviderCheckout", owner, {
        checkoutId: checkout.id,
        customerEmail: "buyer@example.com",
      })
    ).status,
  ).not.toBe(200);
  expect(providerInitialize).not.toHaveBeenCalled();
}, 20_000);

it("lists only the configured marketplace gateway whose routing matches the frozen allocation", async () => {
  await setItem(owner, "sand", 1);
  const paymentCheckout = await confirmShopper(owner);
  await setItem(otherShopper, "sand", 1);
  await setItem(otherShopper, "slate", 1);
  const fulfillmentCheckout = await confirmShopper(otherShopper);
  const { providerCheckoutOps } = await import("../src/provider-checkout-ops.ts");
  const registry = createScopedPaymentProviderRegistry();
  const scope = {
    marketplace: "shop",
    account: "marketplace-provider-listing",
    environment: "test",
  } as const;
  const baseProvider = {
    scope,
    label: "Marketplace gateway",
    checkoutSupport: {
      currencies: ["USD"],
      paymentMethods: [],
      features: [],
    },
    verifyWebhook: async () => null,
  };
  registry.register(scope, {
    ...baseProvider,
    id: "paystack",
    capabilities: { hostedCheckout: true, splits: true },
    checkoutSupport: {
      ...baseProvider.checkoutSupport,
      marketplace: [{ timing: "payment", feeBearer: "platform" }],
    },
    initHostedCheckout: async () => ({ provider: "paystack", url: "https://pay.example/session" }),
    initHostedMarketplaceCheckout: async () => ({
      provider: "paystack",
      url: "https://pay.example/session",
    }),
  });
  registry.register(scope, {
    ...baseProvider,
    id: "flutterwave",
    capabilities: { hostedCheckout: true, sellerTransfers: true },
    checkoutSupport: {
      ...baseProvider.checkoutSupport,
      marketplace: [{ timing: "fulfillment", feeBearer: "platform" }],
    },
    initHostedCheckout: async () => ({
      provider: "flutterwave",
      url: "https://flutterwave.example/session",
    }),
  });
  const marketplace = { resolveSellerSubjects: async () => [] };
  const commonRoute = {
    registry,
    scope,
    successUrl: "https://shop.example/return",
    cancelUrl: "https://shop.example/cancel",
    marketplace,
    verify: providerVerify,
  };
  const operations = providerCheckoutOps(
    "tancommerce",
    (request) => {
      const cookie = request.headers.get("cookie");
      return cookie === `test-session=${owner}`
        ? "shopper:first"
        : cookie === `test-session=${otherShopper}`
          ? "shopper:second"
          : null;
    },
    {
      ...commonRoute,
      providerId: "paystack",
      requirements: {
        style: "hosted",
        currency: "USD",
        paymentMethods: [],
        features: [],
        marketplace: { timing: "payment", feeBearer: "platform" },
      },
      alternatives: [
        {
          ...commonRoute,
          providerId: "flutterwave",
          requirements: {
            style: "hosted",
            currency: "USD",
            paymentMethods: [],
            features: [],
            marketplace: { timing: "fulfillment", feeBearer: "platform" },
          },
        },
      ],
    },
  );
  await bindMarketplaceAllocation(paymentCheckout.id, "payment");
  await bindMarketplaceAllocation(fulfillmentCheckout.id, "fulfillment");
  await expect(
    operations[0].run({ checkoutId: paymentCheckout.id }, marketplaceContext(owner)),
  ).resolves.toEqual([
    {
      id: "paystack",
      label: "Marketplace gateway",
      currency: "USD",
      style: "hosted",
      paymentMethods: [],
      features: [],
      marketplace: { timing: "payment", feeBearer: "platform" },
    },
  ]);
  await expect(
    operations[0].run({ checkoutId: fulfillmentCheckout.id }, marketplaceContext(otherShopper)),
  ).resolves.toEqual([
    {
      id: "flutterwave",
      label: "Marketplace gateway",
      currency: "USD",
      style: "hosted",
      paymentMethods: [],
      features: [],
      marketplace: { timing: "fulfillment", feeBearer: "platform" },
    },
  ]);
}, 20_000);

it("rejects unconfigured and unregistered payment routes without falling back to another gateway", async () => {
  const { providerCheckoutOps } = await import("../src/provider-checkout-ops.ts");
  const { providerCheckoutConfig } = await import("./checkout-fixture.ts");
  const ctx = marketplaceContext(owner);
  const input = {
    checkoutId: `checkout-${"a".repeat(64)}`,
    customerEmail: "buyer@example.com",
  };
  const operations = providerCheckoutOps(
    "tancommerce",
    () => "shopper:first",
    providerCheckoutConfig,
  );
  for (const providerId of ["paypal", "paypal_standard"]) {
    await expect(operations[1].run({ ...input, providerId }, ctx)).rejects.toMatchObject({
      code: "BAD_REQUEST",
      details: { reason: "PAYMENT_PROVIDER_UNAVAILABLE" },
    });
    const missing = providerCheckoutOps("tancommerce", () => "shopper:first", {
      ...providerCheckoutConfig,
      providerId,
    });
    await expect(missing[1].run({ ...input, providerId }, ctx)).rejects.toMatchObject({
      code: "NOT_CONFIGURED",
      details: { reason: "PAYMENT_PROVIDER_UNAVAILABLE" },
    });
  }
  expect(providerInitialize).not.toHaveBeenCalled();
});
