import { createHash } from "node:crypto";
import { commitDocument, getAs, publicContext, runEventDispatch } from "@tanstack/cms-core/server";
import type { CmsOpContext } from "@tanstack/cms-core";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { stripeTaxOrderReference } from "../src/payment-provider/stripe-tax-transaction.ts";
import { stripeOrderRefundOps } from "../src/order-stripe-refund-ops.ts";
import { context, origin, writeVariant } from "./checkout-fixture.ts";

const staff: CmsOpContext = {
  actor: "api" as const,
  request: new Request(origin),
  access: publicContext(),
  session: {
    isAuthenticated: true,
    isAdmin: true,
    role: "admin",
    user: { id: "staff-1" },
    permissions: ["content.read", "content.publish"],
  },
};

const stripeAccountId = "acct_fixture";
const requestId = "11111111-1111-4111-8111-111111111111";
const amount = 1200;

type RefundFixture = {
  id: string;
  object: "refund";
  charge: string;
  payment_intent: string;
  created: number;
  amount: number;
  currency: string;
  status: string;
  metadata: { tancommerceRefundRequest: string | null };
};

function makeInput(orderId: string) {
  return { orderId, requestId, amount };
}

function providerIdentity(orderId: string) {
  const suffix = createHash("sha256").update(orderId).digest("hex").slice(0, 16);
  return {
    paymentIntentId: `pi_${suffix}`,
    chargeId: `ch_${suffix}`,
    sessionId: `cs_test_${suffix}`,
  };
}

async function writePaidStripeOrder(
  id: string,
  overrides: {
    marketplaceEnabled?: boolean;
    marketplaceOrder?: boolean;
    offline?: boolean;
    paymentStatus?: "paid" | "failed";
    amount?: number;
    quote?: unknown;
    completedEffects?: unknown;
    stripeAccountId?: string;
    stripeSessionOptions?: { livemode: boolean };
    stripeTax?: boolean;
    extensionDetails?: unknown;
  } = {},
) {
  const identity = providerIdentity(id);
  await commitDocument(
    "checkout_attempt",
    id,
    {
      cartKey: `cart:${id}`,
      expiresAt: Date.now() + 60_000,
      variantIds: ["mug-blue"],
      quote: overrides.quote ?? {
        version: "a".repeat(64),
        currency: "USD",
        subtotal: overrides.amount ?? 4600,
        payableAmount: overrides.amount ?? 4600,
        items: [{ variantId: "mug-blue", quantity: 2 }],
      },
      paymentStatus: overrides.paymentStatus ?? "paid",
      reservationState: "consumed",
      completedEffects: overrides.completedEffects ?? ["payment", "order", "reservation"],
      stripeAccountId: overrides.stripeAccountId ?? stripeAccountId,
      stripeSessionId: identity.sessionId,
      stripeSessionOptions: overrides.stripeSessionOptions ?? { livemode: false },
      ...(overrides.stripeTax
        ? {
            stripeTaxCalculation: {
              account: stripeAccountId,
              environment: "test",
              calculationId: "taxcalc_fixture",
              amountTotal: 4600,
              tax: 120,
              currency: "USD",
            },
            stripeTaxTransaction: {
              status: "recorded",
              transactionId: "tax_fixture",
              reference: stripeTaxOrderReference(stripeAccountId, "test", id),
            },
          }
        : null),
      ...(overrides.marketplaceEnabled ? { marketplaceEnabled: true } : null),
      published: false,
    },
    { ctx: context },
  );
  await commitDocument(
    "order",
    id,
    {
      checkoutAttemptId: id,
      placedAt: new Date().toISOString(),
      orderNumber: `TC-${id}`,
      customerEmail: `${id}@example.test`,
      amount: overrides.amount ?? 4600,
      currency: "USD",
      items: [
        {
          variantId: "mug-blue",
          quantity: 2,
          unitAmount: 2300,
          ...(overrides.extensionDetails !== undefined
            ? { extensionDetails: overrides.extensionDetails }
            : null),
        },
      ],
      stripePaymentIntentId: identity.paymentIntentId,
      status: "processing",
      paymentStatus: overrides.paymentStatus ?? "paid",
      fulfillmentStatus: "ready",
      published: false,
      ...(overrides.marketplaceOrder
        ? { marketplaceSettlementEventId: `provider-event-${"a".repeat(64)}` }
        : null),
      ...(overrides.offline
        ? {
            offlineStoreKey: "bank_transfer",
            offlinePayment: {
              method: "bank_transfer",
              dueAmount: overrides.amount ?? 4600,
              currency: "USD",
            },
          }
        : null),
    },
    { ctx: context },
  );
}

function mockStripe(options: {
  orderId: string;
  refundStatus?: string;
  throwOnPost?: boolean;
  account?: string;
  sessionMismatch?: boolean;
  beforePost?: () => Promise<void>;
  orderAmount?: number;
  stripeTax?: boolean;
  stripeTaxComponents?: boolean;
}) {
  const identity = providerIdentity(options.orderId);
  const calls: Array<{
    path: string;
    method: string;
    body: URLSearchParams;
    idempotencyKey: string | null;
  }> = [];
  const observedRefunds: Array<RefundFixture> = [];
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_fixture");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (value: string | Request | URL, init?: RequestInit) => {
      const request = new Request(value, init);
      const url = new URL(request.url);
      const body = new URLSearchParams(typeof init?.body === "string" ? init.body : "");
      calls.push({
        path: url.pathname,
        method: request.method,
        body,
        idempotencyKey: request.headers.get("idempotency-key"),
      });
      if (url.pathname === "/v1/account") {
        return Response.json({ id: options.account ?? stripeAccountId, object: "account" });
      }
      if (url.pathname === `/v1/checkout/sessions/${identity.sessionId}`) {
        return Response.json({
          id: identity.sessionId,
          object: "checkout.session",
          mode: "payment",
          status: "complete",
          payment_status: "paid",
          livemode: false,
          client_reference_id: options.sessionMismatch ? "different-attempt" : options.orderId,
          metadata: {
            checkoutAttemptId: options.sessionMismatch ? "different-attempt" : options.orderId,
          },
          amount_total: options.orderAmount ?? 4600,
          currency: "usd",
          payment_intent: identity.paymentIntentId,
        });
      }
      if (url.pathname === `/v1/payment_intents/${identity.paymentIntentId}`) {
        return Response.json({
          id: identity.paymentIntentId,
          object: "payment_intent",
          livemode: false,
          status: "succeeded",
          amount: options.orderAmount ?? 4600,
          amount_received: options.orderAmount ?? 4600,
          currency: "usd",
          latest_charge: identity.chargeId,
        });
      }
      if (url.pathname === `/v1/charges/${identity.chargeId}`) {
        return Response.json({
          id: identity.chargeId,
          object: "charge",
          livemode: false,
          paid: true,
          captured: true,
          amount_captured: options.orderAmount ?? 4600,
          amount_refunded: 0,
          currency: "usd",
          payment_intent: identity.paymentIntentId,
          transfer_data: null,
        });
      }
      if (url.pathname === "/v1/refunds" && request.method === "POST") {
        await options.beforePost?.();
        if (options.throwOnPost) {
          throw new Error("network lost after submission");
        }
        const refund = {
          id: "re_refund123",
          object: "refund" as const,
          charge: identity.chargeId,
          payment_intent: identity.paymentIntentId,
          created: 1_797_360_000,
          amount: Number(body.get("amount")),
          currency: "usd",
          status: options.refundStatus ?? "succeeded",
          metadata: { tancommerceRefundRequest: body.get("metadata[tancommerceRefundRequest]") },
        };
        observedRefunds.push(refund);
        return Response.json(refund);
      }
      if (url.pathname === "/v1/refunds" && request.method === "GET") {
        return Response.json({
          object: "list",
          data: observedRefunds,
          has_more: false,
          url: "/v1/refunds",
        });
      }
      if (options.stripeTax && url.pathname === "/v1/refunds/re_refund123") {
        return Response.json(observedRefunds[0]);
      }
      if (options.stripeTax && url.pathname === "/v1/tax/transactions/tax_fixture") {
        return Response.json({
          id: "tax_fixture",
          object: "tax.transaction",
          type: "transaction",
          currency: "usd",
          livemode: false,
          reference: stripeTaxOrderReference(stripeAccountId, "test", options.orderId),
        });
      }
      if (options.stripeTax && url.pathname === "/v1/tax/transactions/tax_fixture/line_items") {
        return Response.json({
          object: "list",
          has_more: false,
          data: options.stripeTaxComponents
            ? [
                {
                  id: "tax_li_mug",
                  object: "tax.transaction_line_item",
                  type: "transaction",
                  livemode: false,
                  reference: "mug-blue",
                  amount: 4600,
                  amount_tax: 0,
                  tax_behavior: "exclusive",
                },
              ]
            : [],
        });
      }
      if (options.stripeTax && url.pathname === "/v1/tax/transactions/create_reversal") {
        return Response.json({
          id: "tax_reversedfixture",
          object: "tax.transaction",
          type: "reversal",
          currency: "usd",
          livemode: false,
          reference: body.get("reference"),
          reversal: { original_transaction: "tax_fixture" },
        });
      }
      return new Response(null, { status: 404 });
    }),
  );
  return { calls, observedRefunds };
}

function operation(allowed = true) {
  return stripeOrderRefundOps({ authorize: async () => allowed })[0];
}

function refundKey(orderId: string) {
  return `refund-${createHash("sha256")
    .update(JSON.stringify([orderId, requestId]))
    .digest("hex")}`;
}

afterEach(() => vi.unstubAllGlobals());

it("records a Stripe partial refund and replays it without submitting twice", async () => {
  const id = "stripe-refund-success";
  await writePaidStripeOrder(id);
  const stripe = mockStripe({ orderId: id });
  const run = operation();

  await expect(run.run({ orderId: id, requestId, amount }, staff)).resolves.toMatchObject({
    status: "recorded",
    duplicate: false,
    amount,
    refundedAmount: amount,
    remainingAmount: 3400,
    paymentStatus: "partially_refunded",
    providerStatus: "succeeded",
  });
  expect(
    stripe.calls.filter(({ path, method }) => path === "/v1/refunds" && method === "POST"),
  ).toHaveLength(1);
  const post = stripe.calls.find(({ path, method }) => path === "/v1/refunds" && method === "POST");
  expect(post?.idempotencyKey).toBe(refundKey(id));
  expect(post?.body.get("metadata[tancommerceRefundRequest]")).toBe(refundKey(id));
  expect(await getAs(context, { collection: "order", id })).toMatchObject({
    doc: {
      status: "processing",
      paymentStatus: "partially_refunded",
      refundedAmount: amount,
      refundLedger: {
        orderId: id,
        entries: [
          {
            requestId,
            method: "stripe",
            amount,
            externalReference: "re_refund123",
            status: "recorded",
            refundedAt: 1_797_360_000_000,
          },
        ],
      },
    },
  });
  expect(JSON.stringify(await run.run({ orderId: id, requestId, amount }, staff))).not.toContain(
    "re_refund123",
  );
  expect(
    stripe.calls.filter(({ path, method }) => path === "/v1/refunds" && method === "POST"),
  ).toHaveLength(1);
});

it("preserves structured extension line details through a Stripe refund and replay", async () => {
  const id = "stripe-refund-structured-lines";
  const extensionDetails = {
    bundle: { components: [{ sku: "lid", quantity: 2 }], optional: false },
    options: [0, null, { label: "Blue", value: ["matte"] }],
  };
  await writePaidStripeOrder(id, { extensionDetails });
  const before = await getAs(context, { collection: "order", id });
  const stripe = mockStripe({ orderId: id });
  const run = operation();
  await expect(run.run({ orderId: id, requestId, amount }, staff)).resolves.toMatchObject({
    status: "recorded",
  });
  await expect(run.run({ orderId: id, requestId, amount }, staff)).resolves.toMatchObject({
    status: "recorded",
  });
  const after = await getAs(context, { collection: "order", id });
  expect(after?.doc.items).toEqual(before?.doc.items);
  expect(after?.doc.items).toMatchObject([{ extensionDetails }]);
  expect(
    stripe.calls.filter(({ path, method }) => path === "/v1/refunds" && method === "POST"),
  ).toHaveLength(1);
});

it("persists selected Stripe refund components from the confirmed checkout quote", async () => {
  await writePaidStripeOrder("stripe-refund-components", {
    amount: 4600,
    quote: {
      version: "b".repeat(64),
      currency: "USD",
      subtotal: 4600,
      payableAmount: 4600,
      items: [{ variantId: "mug-blue", quantity: 2, lineSubtotal: 4600 }],
      adjustments: { shipping: 0, discount: 0, tax: 0 },
    },
  });
  const stripe = mockStripe({ orderId: "stripe-refund-components" });
  const refund = stripeOrderRefundOps({ authorize: async () => true })[0];
  const input = {
    orderId: "stripe-refund-components",
    requestId: "12111111-1111-4111-8111-111111111111",
    amount: 4600,
    components: {
      items: [{ variantId: "mug-blue" }],
      shipping: false,
      fees: [],
    },
  };

  await expect(refund.run({ ...input, amount: 4599 }, staff)).rejects.toThrow(
    "Refund amount must equal the selected order components.",
  );
  expect(stripe.calls).toHaveLength(0);
  await expect(refund.run(input, staff)).resolves.toMatchObject({
    status: "recorded",
    amount: 4600,
    refundedAmount: 4600,
    paymentStatus: "refunded",
  });
  expect(stripe.calls.filter((call) => call.method === "POST")).toHaveLength(1);
  expect(await getAs(context, { collection: "order", id: input.orderId })).toMatchObject({
    doc: {
      refundLedger: {
        entries: [
          {
            amount: 4600,
            components: {
              items: [
                {
                  variantId: "mug-blue",
                  quantity: 2,
                  amount: 4600,
                  taxAmount: 0,
                },
              ],
            },
          },
        ],
      },
    },
  });
});

it("reserves and reuses the same selected components when Stripe refund outcome is uncertain", async () => {
  const id = "stripe-refund-components-reconcile";
  await writeVariant("mug-blue", { inventory: 3, trackInventory: true });
  await writePaidStripeOrder(id, {
    completedEffects: ["payment", "order", "reservation", "inventory:mug-blue"],
  });
  const stripe = mockStripe({ orderId: id, throwOnPost: true });
  const identity = providerIdentity(id);
  const refund = operation();
  const input = {
    orderId: id,
    requestId,
    amount: 2300,
    components: { items: [{ variantId: "mug-blue", quantity: 1 }], shipping: false, fees: [] },
    restock: true,
  };

  await expect(refund.run(input, staff)).resolves.toMatchObject({
    status: "unknown",
    refundedAmount: 0,
    remainingAmount: 2300,
    paymentStatus: "paid",
  });
  expect(await getAs(context, { collection: "product_variant", id: "mug-blue" })).toMatchObject({
    doc: { inventory: 3 },
  });
  expect(await getAs(context, { collection: "order", id })).toMatchObject({
    doc: {
      refundLedger: {
        entries: [
          {
            status: "provider_unknown",
            amount: 2300,
            components: { items: [{ variantId: "mug-blue", quantity: 1, amount: 2300 }] },
          },
        ],
      },
    },
  });
  await expect(
    refund.run({ ...input, components: { items: [], shipping: true, fees: [] } }, staff),
  ).rejects.toThrow("reused with different details");

  stripe.observedRefunds.push({
    id: "re_components123",
    object: "refund",
    charge: identity.chargeId,
    payment_intent: identity.paymentIntentId,
    created: 1_797_360_000,
    amount: 2300,
    currency: "usd",
    status: "succeeded",
    metadata: { tancommerceRefundRequest: refundKey(id) },
  });
  await expect(refund.run(input, staff)).resolves.toMatchObject({
    status: "recorded",
    duplicate: true,
    amount: 2300,
    refundedAmount: 2300,
    remainingAmount: 2300,
    paymentStatus: "partially_refunded",
    restockStatus: "completed",
    restocked: true,
  });
  expect(await getAs(context, { collection: "product_variant", id: "mug-blue" })).toMatchObject({
    doc: { inventory: 4 },
  });
  await expect(refund.run(input, staff)).resolves.toMatchObject({
    status: "recorded",
    duplicate: true,
    restockStatus: "completed",
    restocked: true,
  });
  expect(await getAs(context, { collection: "product_variant", id: "mug-blue" })).toMatchObject({
    doc: { inventory: 4 },
  });
  expect(
    stripe.calls.filter(({ path, method }) => path === "/v1/refunds" && method === "POST"),
  ).toHaveLength(1);
  expect(
    stripe.calls.filter(({ path, method }) => path === "/v1/refunds" && method === "GET"),
  ).toHaveLength(1);
});

it("reserves an uncertain Stripe request and reconciles it by readback without another POST", async () => {
  const id = "stripe-refund-reconcile";
  await writePaidStripeOrder(id);
  const stripe = mockStripe({ orderId: id, throwOnPost: true });
  const identity = providerIdentity(id);
  const run = operation();
  const input = { orderId: id, requestId, amount };

  await expect(run.run(input, staff)).resolves.toMatchObject({
    status: "unknown",
    refundedAmount: 0,
    remainingAmount: 3400,
    paymentStatus: "paid",
  });
  expect(await getAs(context, { collection: "order", id })).toMatchObject({
    doc: {
      refundedAmount: 0,
      paymentStatus: "paid",
      refundLedger: { entries: [{ status: "provider_unknown", amount }] },
    },
  });
  stripe.observedRefunds.push({
    id: "re_refund123",
    object: "refund",
    charge: identity.chargeId,
    payment_intent: identity.paymentIntentId,
    created: 1_797_360_000,
    amount,
    currency: "usd",
    status: "succeeded",
    metadata: { tancommerceRefundRequest: refundKey(id) },
  });

  await expect(run.run(input, staff)).resolves.toMatchObject({
    status: "recorded",
    duplicate: true,
    refundedAmount: amount,
    remainingAmount: 3400,
    paymentStatus: "partially_refunded",
  });
  expect(
    stripe.calls.filter(({ path, method }) => path === "/v1/refunds" && method === "POST"),
  ).toHaveLength(1);
  expect(
    stripe.calls.filter(({ path, method }) => path === "/v1/refunds" && method === "GET"),
  ).toHaveLength(1);
});

it("keeps provider-pending refunds reserved and blocks an over-refund", async () => {
  const id = "stripe-refund-pending";
  await writePaidStripeOrder(id);
  mockStripe({ orderId: id, refundStatus: "pending" });
  const run = operation();

  await expect(run.run({ orderId: id, requestId, amount: 3000 }, staff)).resolves.toMatchObject({
    status: "pending",
    remainingAmount: 1600,
    paymentStatus: "paid",
  });
  await expect(
    run.run(
      {
        orderId: id,
        requestId: "22222222-2222-4222-8222-222222222222",
        amount: 1601,
      },
      staff,
    ),
  ).rejects.toThrow("remaining order amount");
});

it("serializes concurrent refund claims before either provider result is known", async () => {
  const id = "stripe-refund-concurrent";
  await writePaidStripeOrder(id);
  let markPostStarted!: () => void;
  let releasePost!: () => void;
  const postStarted = new Promise<void>((resolve) => {
    markPostStarted = resolve;
  });
  const postGate = new Promise<void>((resolve) => {
    releasePost = resolve;
  });
  mockStripe({
    orderId: id,
    refundStatus: "pending",
    beforePost: async () => {
      markPostStarted();
      await postGate;
    },
  });
  const run = operation();
  const firstRequest = run.run({ orderId: id, requestId, amount: 3000 }, staff);
  await postStarted;

  await expect(
    run.run(
      {
        orderId: id,
        requestId: "22222222-2222-4222-8222-222222222222",
        amount: 1601,
      },
      staff,
    ),
  ).rejects.toThrow("remaining order amount");
  releasePost();
  await expect(firstRequest).resolves.toMatchObject({
    status: "pending",
    remainingAmount: 1600,
  });
});

it("rejects unauthorized, marketplace, offline, unpaid, and mismatched account refunds safely", async () => {
  await writePaidStripeOrder("stripe-refund-denied");
  await writePaidStripeOrder("stripe-refund-marketplace", { marketplaceEnabled: true });
  await writePaidStripeOrder("stripe-refund-marketplace-order", { marketplaceOrder: true });
  await writePaidStripeOrder("stripe-refund-offline", { offline: true });
  await writePaidStripeOrder("stripe-refund-unpaid", { paymentStatus: "failed" });
  await writePaidStripeOrder("stripe-refund-account", { stripeAccountId: "acct_expected" });
  const stripe = mockStripe({ orderId: "stripe-refund-account" });
  const denied = operation(false);
  const run = operation();
  await expect(denied.run(makeInput("stripe-refund-denied"), staff)).rejects.toThrow("not found");
  await expect(run.run(makeInput("stripe-refund-marketplace"), staff)).rejects.toThrow(
    "marketplace refund workflow",
  );
  await expect(run.run(makeInput("stripe-refund-marketplace-order"), staff)).rejects.toThrow(
    "single-store Stripe orders",
  );
  await expect(run.run(makeInput("stripe-refund-offline"), staff)).rejects.toThrow(
    "single-store Stripe orders",
  );
  await expect(run.run(makeInput("stripe-refund-unpaid"), staff)).rejects.toThrow(
    "payment identity is unavailable",
  );
  await expect(run.run(makeInput("stripe-refund-account"), staff)).resolves.toMatchObject({
    status: "failed",
    refundedAmount: 0,
    remainingAmount: 4600,
  });
  expect(
    stripe.calls.filter(({ path, method }) => path === "/v1/refunds" && method === "POST"),
  ).toHaveLength(0);
  expect(await getAs(context, { collection: "order", id: "stripe-refund-denied" })).toMatchObject({
    doc: { refundLedger: {} },
  });
});

it("rejects an oversized request before creating a provider reservation", async () => {
  const id = "stripe-refund-excessive";
  await writePaidStripeOrder(id);
  const stripe = mockStripe({ orderId: id });
  const run = operation();

  await expect(run.run({ orderId: id, requestId, amount: 4601 }, staff)).rejects.toThrow(
    "remaining order amount",
  );
  expect(stripe.calls).toHaveLength(0);
  expect(await getAs(context, { collection: "order", id })).toMatchObject({
    doc: { refundLedger: {} },
  });
});

it("refuses a Stripe session that does not resolve to the stored checkout attempt", async () => {
  const id = "stripe-refund-session-mismatch";
  await writePaidStripeOrder(id);
  const stripe = mockStripe({ orderId: id, sessionMismatch: true });

  await expect(operation().run(makeInput(id), staff)).resolves.toMatchObject({
    status: "failed",
    refundedAmount: 0,
    remainingAmount: 4600,
  });
  expect(
    stripe.calls.filter(({ path, method }) => path === "/v1/refunds" && method === "POST"),
  ).toHaveLength(0);
});

it("records partial shipping and fee allocations through the Stripe refund operation", async () => {
  const id = "stripe-partial-shipping-fees";
  await writePaidStripeOrder(id, {
    amount: 4930,
    quote: {
      currency: "USD",
      payableAmount: 4930,
      subtotal: 4600,
      items: [{ variantId: "mug-blue", quantity: 2, lineSubtotal: 4600 }],
      adjustments: {
        shipping: 200,
        discount: 0,
        tax: 30,
        taxBreakdown: {
          priceBasis: "exclusive",
          lines: [
            {
              variantId: "mug-blue",
              amount: 4600,
              netAmount: 4600,
              taxes: [],
              taxAmount: 0,
              grossAmount: 4600,
            },
          ],
          shipping: {
            amount: 200,
            netAmount: 200,
            taxes: [{ rateId: 1, amount: 20 }],
            taxAmount: 20,
            grossAmount: 220,
          },
          taxAmount: 30,
        },
        fees: [
          {
            id: "service",
            name: "Service",
            amount: 100,
            taxAmount: 10,
            taxes: [{ rateId: 1, amount: 10 }],
            grossAmount: 110,
          },
        ],
      },
    },
  });
  const stripe = mockStripe({ orderId: id, orderAmount: 4930 });
  const refund = stripeOrderRefundOps({ authorize: async () => true })[0];
  const input = {
    orderId: id,
    requestId,
    amount: 165,
    components: {
      items: [],
      shipping: true,
      shippingAmount: 110,
      fees: ["service"],
      feeAmounts: [{ id: "service", amount: 55 }],
    },
  };
  await expect(refund.run(input, staff)).resolves.toMatchObject({
    status: "recorded",
    refundedAmount: 165,
  });
  await expect(
    refund.run(
      {
        ...input,
        components: {
          ...input.components,
          shippingAmount: 111,
          feeAmounts: [{ id: "service", amount: 54 }],
        },
      },
      staff,
    ),
  ).rejects.toThrow("reused with different details");
  expect(
    stripe.calls.filter(({ path, method }) => path === "/v1/refunds" && method === "POST"),
  ).toHaveLength(1);
  expect(await getAs(context, { collection: "order", id })).toMatchObject({
    doc: {
      refundLedger: {
        entries: [
          {
            components: {
              shipping: { amount: 110, taxAmount: 10 },
              fees: [{ id: "service", amount: 55, taxAmount: 5 }],
            },
          },
        ],
      },
    },
  });
});

it("dispatches a tax reversal once for a confirmed Stripe checkout refund", async () => {
  const id = "stripe-refund-with-tax";
  await writePaidStripeOrder(id, { stripeTax: true });
  const stripe = mockStripe({ orderId: id, stripeTax: true });
  const run = operation();
  const input = { orderId: id, requestId, amount };
  await expect(run.run(input, staff)).resolves.toMatchObject({
    status: "recorded",
    duplicate: false,
  });
  await expect(run.run(input, staff)).resolves.toMatchObject({
    status: "recorded",
    duplicate: true,
  });
  await runEventDispatch();
  await vi.waitFor(async () => {
    const attempt = await getAs(context, { collection: "checkout_attempt", id });
    expect(attempt?.doc.stripeTaxReversals).toMatchObject({
      [requestId]: { status: "reversed", transactionId: "tax_reversedfixture" },
    });
  });
  const reversals = stripe.calls.filter(
    ({ path }) => path === "/v1/tax/transactions/create_reversal",
  );
  expect(reversals).toHaveLength(1);
  expect(reversals[0]?.body.get("flat_amount")).toBe("-1200");
  expect(reversals[0]?.idempotencyKey).toBe(reversals[0]?.body.get("reference"));
}, 20_000);

it("does not dispatch a tax reversal for a pending Stripe checkout refund", async () => {
  const id = "stripe-refund-with-tax-pending";
  await writePaidStripeOrder(id, { stripeTax: true });
  const stripe = mockStripe({ orderId: id, stripeTax: true, refundStatus: "pending" });
  await expect(operation().run({ orderId: id, requestId, amount }, staff)).resolves.toMatchObject({
    status: "pending",
  });
  await runEventDispatch();
  expect(stripe.calls.some(({ path }) => path.includes("/v1/tax/transactions"))).toBe(false);
});

it("keeps item-level tax refunds for allocation instead of submitting a proportional reversal", async () => {
  const id = "stripe-refund-with-tax-component";
  await writePaidStripeOrder(id, { stripeTax: true });
  const stripe = mockStripe({ orderId: id, stripeTax: true });
  await expect(
    operation().run(
      {
        orderId: id,
        requestId,
        amount: 2300,
        components: { items: [{ variantId: "mug-blue", quantity: 1 }], shipping: false, fees: [] },
      },
      staff,
    ),
  ).resolves.toMatchObject({ status: "recorded" });
  await runEventDispatch();
  await vi.waitFor(async () => {
    const attempt = await getAs(context, { collection: "checkout_attempt", id });
    expect(attempt?.doc.stripeTaxReversals).toMatchObject({
      [requestId]: { status: "allocation_required" },
    });
  });
  expect(stripe.calls.some(({ path }) => path.endsWith("/create_reversal"))).toBe(false);
}, 20_000);

it("dispatches an item-level tax reversal against the original Stripe line", async () => {
  const id = "stripe-refund-with-tax-matched-component";
  await writePaidStripeOrder(id, { stripeTax: true });
  const stripe = mockStripe({ orderId: id, stripeTax: true, stripeTaxComponents: true });
  await expect(
    operation().run(
      {
        orderId: id,
        requestId,
        amount: 2300,
        components: { items: [{ variantId: "mug-blue", quantity: 1 }], shipping: false, fees: [] },
      },
      staff,
    ),
  ).resolves.toMatchObject({ status: "recorded" });
  await runEventDispatch();
  await vi.waitFor(async () => {
    const attempt = await getAs(context, { collection: "checkout_attempt", id });
    expect(attempt?.doc.stripeTaxReversals).toMatchObject({
      [requestId]: { status: "reversed", transactionId: "tax_reversedfixture" },
    });
  });
  const reversal = stripe.calls.find(({ path }) => path.endsWith("/create_reversal"));
  expect(reversal?.body.get("line_items[0][original_line_item]")).toBe("tax_li_mug");
  expect(reversal?.body.get("line_items[0][amount]")).toBe("-2300");
  expect(reversal?.body.has("flat_amount")).toBe(false);
}, 20_000);
