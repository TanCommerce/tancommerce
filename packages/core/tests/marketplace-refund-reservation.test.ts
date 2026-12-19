import { createHash, randomUUID } from "node:crypto";
import { createCmsApiHandler } from "@tanstack/cms-api/http";
import { createCmsClient } from "@tanstack/cms-client";
import {
  commitDocument,
  getAs,
  getStorage,
  listAs,
  publicContext,
} from "@tanstack/cms-core/server";
import type { CmsOpContext } from "@tanstack/cms-core";
import { expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import type { StorageOps } from "@tanstack/cms-core/storage";
import { getCheckoutQuote } from "../src/checkout-quote.ts";
import { confirmCheckout, readReservation } from "../src/checkout-store.ts";
import { allocateStock } from "../src/checkout-settlement.ts";
import { createCartOps } from "../src/cart.ts";
import { recoverStripeMarketplaceRefunds } from "../src/index.ts";
import { marketplaceRefundOps } from "../src/marketplace-refund-ops.ts";
import { reserveMarketplaceRefund } from "../src/marketplace-refund-reservation.ts";
import { processFlutterwaveMarketplaceRefund } from "../src/index.ts";
import {
  claimMarketplaceRefundDispatch,
  markMarketplaceRefundUnknown,
  restockMarketplaceRefund,
} from "../src/marketplace-refund-dispatch.ts";
import { providerCheckoutIdentityKey } from "../src/provider-checkout-start.ts";
import type { FlutterwaveMarketplaceRefundAdapter } from "../src/marketplace-refund-dispatch.ts";
import {
  context,
  editor,
  grantedStaff,
  op,
  origin,
  owner,
  refundGrant,
  setItem,
  staff,
} from "./checkout-fixture.ts";

function typedClient(token: string) {
  return createCmsClient({
    baseUrl: origin,
    fetch: (requestInfo, init) => {
      const request = new Request(requestInfo, init);
      const headers = new Headers(request.headers);
      headers.set("origin", origin);
      headers.set("cookie", `test-session=${token}`);
      return createCmsApiHandler()(new Request(request, { headers }));
    },
  });
}

async function paidMarketplaceOrder(freeSand = false) {
  await setItem(owner, "sand", 1);
  await setItem(owner, "slate", 1);
  const pricing = {
    request: new Request(origin),
    ...(freeSand && { resolveAdjustments: async () => ({ shipping: 0, discount: 2300, tax: 0 }) }),
    marketplace: {
      lockForCheckout: async () => {},
      resolve: async () => ({
        marketplaceId: "market-a",
        policyRevision: "v1",
        defaultCommissionBps: freeSand ? 10_000 : 3000,
        feeBearer: "platform" as const,
        routing: "payment" as const,
        lines: [
          { variantId: "sand", sellerId: "a" },
          { variantId: "slate", sellerId: "b" },
        ],
        discounts: freeSand ? [{ id: "free-sand", amount: 2300, eligibleLineIds: ["sand"] }] : [],
      }),
    },
  };
  const quote = await getCheckoutQuote("tancommerce", "shopper:first", pricing);
  const attempt = await confirmCheckout(
    "tancommerce",
    "shopper:first",
    quote.version,
    randomUUID(),
    pricing,
  );
  const stored = await getAs(context, { collection: "checkout_attempt", id: attempt.id });
  if (!stored) {
    throw new Error("Missing attempt");
  }
  // Synthetic verified payment state; the zero-value case actually consumes stock.
  let completedEffects: Array<string> | undefined;
  if (freeSand) {
    const storage = await getStorage();
    const allocated = await storage.transaction((tx) =>
      allocateStock(tx, attempt.id, readReservation(stored.doc).quote.items),
    );
    if (!allocated) {
      throw new Error("stock allocation failed");
    }
    completedEffects = [
      "payment",
      "order",
      "reservation",
      ...allocated.allocatedVariants.map((id) => `inventory:${id}`),
    ];
  }
  await commitDocument(
    "checkout_attempt",
    attempt.id,
    {
      ...stored.doc,
      paymentStatus: "paid",
      reservationState: "consumed",
      ...(completedEffects && { completedEffects }),
    },
    { ctx: context },
  );
  await commitDocument(
    "order",
    attempt.id,
    {
      checkoutAttemptId: attempt.id,
      orderNumber: attempt.id,
      stripePaymentIntentId: "pi_fixture",
      amount: quote.payableAmount,
      currency: quote.currency,
      items: quote.items,
      fulfillmentStatus: "ready",
      status: "paid",
      paymentStatus: "paid",
      published: false,
    },
    { ctx: context },
  );
  return attempt.id;
}

function hash(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

async function bindFlutterwavePayment(orderId: string) {
  const scope = { marketplace: "market-a", account: "flw-merchant", environment: "test" } as const;
  const attemptRow = await getAs(context, { collection: "checkout_attempt", id: orderId });
  const orderRow = await getAs(context, { collection: "order", id: orderId });
  if (!attemptRow || !orderRow) {
    throw new Error("Marketplace payment fixture is incomplete");
  }
  const reference = `flw-${"a".repeat(38)}`;
  const paymentId = "fw_tx_123";
  await commitDocument(
    "checkout_attempt",
    orderId,
    {
      ...attemptRow.doc,
      providerAttempt: {
        provider: "flutterwave",
        scope,
        reference,
        digest: "b".repeat(64),
        state: "ready",
        url: "https://checkout.flutterwave.com/pay/session",
      },
      providerIdentity: {
        provider: "flutterwave",
        account: scope.account,
        environment: "test",
        reference,
      },
      providerReferenceKey: providerCheckoutIdentityKey(
        "flutterwave",
        scope,
        reference,
        "reference",
      ),
    },
    { ctx: context },
  );
  await commitDocument(
    "order",
    orderId,
    {
      ...orderRow.doc,
      providerPaymentIdentity: {
        provider: "flutterwave",
        account: scope.account,
        environment: scope.environment,
        paymentId,
      },
      providerPaymentKey: hash(
        JSON.stringify(["flutterwave", scope.account, scope.environment, paymentId]),
      ),
      marketplaceSettlementEventId: `provider-event-${"c".repeat(64)}`,
    },
    { ctx: context },
  );
  return { scope, reference, paymentId };
}

it("restocks a zero-paid unit once without creating a provider dispatch", async () => {
  const orderId = await paidMarketplaceOrder(true);
  const requestId = randomUUID();
  const reserved = await reserveMarketplaceRefund({
    orderId,
    requestId,
    actor: "staff",
    exposureAcknowledged: false,
    selection: { kind: "partial", lines: [{ lineId: "sand", quantity: 1 }], shipping: 0, tax: 0 },
  });
  expect(reserved.amount).toBe(0);
  expect(await claimMarketplaceRefundDispatch({ orderId, requestId })).toEqual({
    status: "no_provider_required",
  });
  const sand = await getAs(context, { collection: "product_variant", id: "sand" });
  const slate = await getAs(context, { collection: "product_variant", id: "slate" });
  if (!sand || !slate) {
    throw new Error("variant missing");
  }
  const restock = { orderId, requestId, actor: "staff", authorize: async () => true };
  expect(await restockMarketplaceRefund(restock)).toEqual({
    status: "restocked",
    duplicate: false,
  });
  expect(await restockMarketplaceRefund(restock)).toEqual({ status: "restocked", duplicate: true });
  expect(await getAs(context, { collection: "product_variant", id: "sand" })).toMatchObject({
    doc: { inventory: Number(sand.doc.inventory) + 1 },
  });
  expect(await getAs(context, { collection: "product_variant", id: "slate" })).toMatchObject({
    doc: { inventory: slate.doc.inventory },
  });
  expect((await listAs(context, { collection: "marketplace_refund_dispatch" })).items).toHaveLength(
    0,
  );
});

it("reserves a seller unit once, makes same-request retries idempotent, and rejects changed requests", async () => {
  const orderId = await paidMarketplaceOrder();
  const requestId = randomUUID();
  const input = {
    orderId,
    requestId,
    actor: "staff-one",
    exposureAcknowledged: true,
    selection: {
      kind: "partial" as const,
      lines: [{ lineId: "sand", quantity: 1 }],
      shipping: 0,
      tax: 0,
    },
  };
  const first = await reserveMarketplaceRefund(input);
  expect(first).toMatchObject({ status: "reserved", amount: 2300, duplicate: false });
  expect(await reserveMarketplaceRefund(input)).toEqual({ ...first, duplicate: true });
  await expect(
    reserveMarketplaceRefund({
      ...input,
      selection: { ...input.selection, lines: [{ lineId: "slate", quantity: 1 }] },
    }),
  ).rejects.toThrow();
  await expect(reserveMarketplaceRefund({ ...input, requestId: randomUUID() })).rejects.toThrow();
  const other = await reserveMarketplaceRefund({
    ...input,
    requestId: randomUUID(),
    selection: { ...input.selection, lines: [{ lineId: "slate", quantity: 1 }] },
  });
  expect(other).toMatchObject({ status: "reserved", amount: 2300, duplicate: false });
  await expect(
    reserveMarketplaceRefund({ ...input, requestId: randomUUID(), selection: { kind: "full" } }),
  ).rejects.toThrow("No refundable");
  const records = (await listAs(context, { collection: "marketplace_refund_ledger" })).items;
  expect(records).toHaveLength(1);
  for (const token of [undefined, owner, staff]) {
    expect(
      await (
        await op("get", {
          token,
          input: { collection: "marketplace_refund_ledger", id: records[0].id },
        })
      ).json(),
    ).toEqual({ result: null });
  }
  const ledger = z
    .looseObject({
      entries: z.array(z.looseObject({ allocation: z.looseObject({ amount: z.number() }) })),
    })
    .parse(records[0].doc.ledger);
  ledger.entries[0].allocation.amount = 1;
  await commitDocument(
    "marketplace_refund_ledger",
    records[0].id,
    { ...records[0].doc, ledger },
    { ctx: context },
  );
  await expect(reserveMarketplaceRefund(input)).rejects.toThrow("ledger is inconsistent");
}, 20_000);

it("reconciles an uncertain Flutterwave refund by its persisted request identity without resubmitting", async () => {
  const orderId = await paidMarketplaceOrder();
  const { scope, reference, paymentId } = await bindFlutterwavePayment(orderId);
  const requestId = randomUUID();
  await reserveMarketplaceRefund({
    orderId,
    requestId,
    actor: "staff-one",
    exposureAcknowledged: true,
    selection: { kind: "partial", lines: [{ lineId: "sand", quantity: 1 }], shipping: 0, tax: 0 },
  });
  const inspectedRequests: Array<
    Parameters<FlutterwaveMarketplaceRefundAdapter["inspectByRequest"]>[0]
  > = [];
  const submitOnce = vi.fn(
    async (_input: Parameters<FlutterwaveMarketplaceRefundAdapter["submitOnce"]>[0]) => ({
      status: "unknown" as const,
    }),
  );
  const inspectByRequest = vi.fn(
    async (input: Parameters<FlutterwaveMarketplaceRefundAdapter["inspectByRequest"]>[0]) => {
      inspectedRequests.push(input);
      return {
        status: "observed" as const,
        refundId: "flw_refund_456",
        providerStatus: "succeeded" as const,
      };
    },
  );
  const adapter: FlutterwaveMarketplaceRefundAdapter = {
    scope,
    verify: vi.fn(
      async (input: { reference: string; amount: { amount: number; currency: string } }) => ({
        status: "verified_paid" as const,
        reference: input.reference,
        paymentId,
        amount: input.amount,
      }),
    ),
    submitOnce,
    inspect: vi.fn(async () => ({ status: "unavailable" as const })),
    inspectByRequest,
  };

  expect(await processFlutterwaveMarketplaceRefund({ orderId, requestId, adapter })).toEqual({
    status: "unknown",
  });
  expect(await processFlutterwaveMarketplaceRefund({ orderId, requestId, adapter })).toEqual({
    status: "observed",
    refundId: "flw_refund_456",
    providerStatus: "succeeded",
  });
  expect(adapter.submitOnce).toHaveBeenCalledTimes(1);
  expect(adapter.inspectByRequest).toHaveBeenCalledTimes(1);
  const observedRequest = inspectedRequests[0];
  if (!observedRequest) {
    throw new Error("Flutterwave refund request was not inspected");
  }
  expect(observedRequest).toMatchObject({
    chargeId: paymentId,
    amount: { amount: 2300, currency: "USD" },
    reason: "requested_by_customer",
    requestId: expect.stringMatching(/^refund-[a-f0-9]{64}$/),
  });
  expect(observedRequest.window.from).toMatch(/Z$/);
  expect(observedRequest.window.to).toMatch(/Z$/);
  expect((await getAs(context, { collection: "order", id: orderId }))?.doc).toMatchObject({
    marketplaceRefundedAmount: 2300,
  });
  expect(reference).toMatch(/^flw-[a-f0-9]{38}$/);
});

it("rolls back a reservation when its surrounding transaction fails", async () => {
  const orderId = await paidMarketplaceOrder();
  const input = {
    orderId,
    requestId: randomUUID(),
    actor: "staff-one",
    exposureAcknowledged: true,
    selection: {
      kind: "partial" as const,
      lines: [{ lineId: "sand", quantity: 1 }],
      shipping: 0,
      tax: 0,
    },
  };
  const storage = await getStorage();
  await expect(
    storage.transaction(async () => {
      await reserveMarketplaceRefund(input);
      throw new Error("interrupted");
    }),
  ).rejects.toThrow("interrupted");
  expect((await listAs(context, { collection: "marketplace_refund_ledger" })).items).toHaveLength(
    0,
  );
  expect(await reserveMarketplaceRefund(input)).toMatchObject({
    status: "reserved",
    duplicate: false,
  });
}, 20_000);

it("serializes distinct requests for the last remaining unit and requires exposure acknowledgement", async () => {
  const orderId = await paidMarketplaceOrder();
  const input = {
    orderId,
    actor: "staff-one",
    exposureAcknowledged: false,
    selection: {
      kind: "partial" as const,
      lines: [{ lineId: "sand", quantity: 1 }],
      shipping: 0,
      tax: 0,
    },
  };
  await expect(reserveMarketplaceRefund({ ...input, requestId: randomUUID() })).rejects.toThrow(
    /acknowledg/i,
  );
  const results = await Promise.allSettled([
    reserveMarketplaceRefund({ ...input, exposureAcknowledged: true, requestId: randomUUID() }),
    reserveMarketplaceRefund({ ...input, exposureAcknowledged: true, requestId: randomUUID() }),
  ]);
  expect(results.filter((entry) => entry.status === "fulfilled")).toHaveLength(1);
  expect(results.filter((entry) => entry.status === "rejected")).toHaveLength(1);
}, 20_000);

it("claims a reserved refund once and keeps a lost response unresolved", async () => {
  const orderId = await paidMarketplaceOrder();
  const requestId = randomUUID();
  await reserveMarketplaceRefund({
    orderId,
    requestId,
    actor: "staff-one",
    exposureAcknowledged: true,
    selection: { kind: "partial", lines: [{ lineId: "sand", quantity: 1 }], shipping: 0, tax: 0 },
  });
  const claim = await claimMarketplaceRefundDispatch({ orderId, requestId });
  expect(claim).toMatchObject({
    status: "claimed",
    amount: 2300,
    currency: "USD",
    requestKey: expect.stringMatching(/^refund-[a-f0-9]{64}$/),
    token: expect.stringMatching(/^[a-f0-9]{64}$/),
  });
  if (claim.status !== "claimed") {
    throw new Error("missing claim");
  }
  expect(await claimMarketplaceRefundDispatch({ orderId, requestId })).toEqual({
    status: "needs_reconciliation",
  });
  expect(await markMarketplaceRefundUnknown({ orderId, requestId, token: "f".repeat(64) })).toBe(
    false,
  );
  expect(await markMarketplaceRefundUnknown({ orderId, requestId, token: claim.token })).toBe(true);
  expect(await markMarketplaceRefundUnknown({ orderId, requestId, token: claim.token })).toBe(
    false,
  );
  expect(await claimMarketplaceRefundDispatch({ orderId, requestId })).toEqual({
    status: "needs_reconciliation",
  });
  const records = (await listAs(context, { collection: "marketplace_refund_dispatch" })).items;
  expect(records).toHaveLength(1);
  expect(JSON.stringify(records)).not.toContain(claim.token);
  for (const token of [undefined, owner, staff]) {
    expect(
      await (
        await op("get", {
          token,
          input: { collection: "marketplace_refund_dispatch", id: records[0].id },
        })
      ).json(),
    ).toEqual({ result: null });
  }
}, 20_000);

it("allows only one simultaneous claim and rejects corrupted reservations", async () => {
  const orderId = await paidMarketplaceOrder();
  const requestId = randomUUID();
  await reserveMarketplaceRefund({
    orderId,
    requestId,
    actor: "staff-one",
    exposureAcknowledged: true,
    selection: { kind: "partial", lines: [{ lineId: "sand", quantity: 1 }], shipping: 0, tax: 0 },
  });
  const claims = await Promise.all([
    claimMarketplaceRefundDispatch({ orderId, requestId }),
    claimMarketplaceRefundDispatch({ orderId, requestId }),
  ]);
  expect(claims.filter((claim) => claim.status === "claimed")).toHaveLength(1);
  expect(claims.filter((claim) => claim.status === "needs_reconciliation")).toHaveLength(1);
  const ledgerRow = (await listAs(context, { collection: "marketplace_refund_ledger" })).items[0];
  const ledger = z
    .looseObject({
      entries: z.array(z.looseObject({ allocation: z.looseObject({ amount: z.number() }) })),
    })
    .parse(ledgerRow.doc.ledger);
  ledger.entries[0].allocation.amount = 1;
  await commitDocument(
    "marketplace_refund_ledger",
    ledgerRow.id,
    { ...ledgerRow.doc, ledger },
    { ctx: context },
  );
  await expect(claimMarketplaceRefundDispatch({ orderId, requestId })).rejects.toThrow(
    "inconsistent",
  );
}, 20_000);

it("reviews refund exposure before reserving and rejects a stale review", async () => {
  const orderId = await paidMarketplaceOrder();
  refundGrant.mockImplementation(async ({ session }) => session.user?.id === "grantedStaff");
  const selection = {
    kind: "partial" as const,
    lines: [{ lineId: "sand", quantity: 1 }],
    shipping: 0,
    tax: 0,
  };
  const preview = () =>
    op("tancommercePreviewMarketplaceRefund", {
      token: grantedStaff,
      input: { orderId, selection },
    });
  expect(
    (
      await op("tancommercePreviewMarketplaceRefund", {
        token: owner,
        input: { orderId, selection },
      })
    ).status,
  ).not.toBe(200);
  const reviewed = await preview();
  expect(reviewed.status).toBe(200);
  const result = z
    .object({
      result: z.object({
        amount: z.number(),
        currency: z.string(),
        reviewToken: z.hash("sha256"),
        sellerRecovery: z.array(z.object({ sellerId: z.string(), recovery: z.number() })),
        sellerRecoveryStatus: z.string(),
        requiresExposureAcknowledgement: z.boolean(),
      }),
    })
    .parse(await reviewed.json()).result;
  expect(result).toMatchObject({
    amount: 2300,
    currency: "USD",
    sellerRecovery: [{ sellerId: "a", recovery: 1610 }],
    sellerRecoveryStatus: "manual_review_required",
    requiresExposureAcknowledgement: true,
  });
  expect((await listAs(context, { collection: "marketplace_refund_ledger" })).items).toHaveLength(
    0,
  );
  refundGrant.mockImplementation(async ({ action }) => action === "preview");
  expect(
    (
      await op("tancommerceReserveMarketplaceRefund", {
        token: grantedStaff,
        method: "POST",
        input: {
          orderId,
          requestId: randomUUID(),
          selection,
          exposureAcknowledged: true,
          reviewToken: result.reviewToken,
        },
      })
    ).status,
  ).not.toBe(200);
  refundGrant.mockResolvedValue(true);
  expect(
    (
      await op("tancommerceReserveMarketplaceRefund", {
        token: staff,
        method: "POST",
        input: {
          orderId,
          requestId: randomUUID(),
          selection,
          exposureAcknowledged: true,
          reviewToken: result.reviewToken,
        },
      })
    ).status,
  ).not.toBe(200);
  expect((await listAs(context, { collection: "marketplace_refund_ledger" })).items).toHaveLength(
    0,
  );
  await reserveMarketplaceRefund({
    orderId,
    requestId: randomUUID(),
    actor: "staff",
    exposureAcknowledged: true,
    selection: { kind: "partial", lines: [{ lineId: "slate", quantity: 1 }], shipping: 0, tax: 0 },
  });
  const requestId = randomUUID();
  expect(
    (
      await op("tancommerceReserveMarketplaceRefund", {
        token: grantedStaff,
        method: "POST",
        input: {
          orderId,
          requestId,
          selection,
          exposureAcknowledged: true,
          reviewToken: result.reviewToken,
        },
      })
    ).status,
  ).not.toBe(200);
  const fresh = z
    .object({ result: z.object({ reviewToken: z.hash("sha256") }) })
    .parse(await (await preview()).json()).result;
  const accepted = {
    orderId,
    requestId,
    selection,
    exposureAcknowledged: true,
    reviewToken: fresh.reviewToken,
  };
  expect(
    (
      await op("tancommerceReserveMarketplaceRefund", {
        token: grantedStaff,
        method: "POST",
        input: accepted,
      })
    ).status,
  ).toBe(200);
  expect(
    await (
      await op("tancommerceReserveMarketplaceRefund", {
        token: grantedStaff,
        method: "POST",
        input: accepted,
      })
    ).json(),
  ).toMatchObject({ result: { duplicate: true } });
});

it("allows only one concurrently reviewed refund to reserve against the same ledger revision", async () => {
  const orderId = await paidMarketplaceOrder();
  refundGrant.mockResolvedValue(true);
  const selections = ["sand", "slate"].map((lineId) => ({
    kind: "partial" as const,
    lines: [{ lineId, quantity: 1 }],
    shipping: 0,
    tax: 0,
  }));
  const reviews = await Promise.all(
    selections.map(async (selection) => {
      const response = await op("tancommercePreviewMarketplaceRefund", {
        token: grantedStaff,
        input: { orderId, selection },
      });
      return z
        .object({ result: z.object({ reviewToken: z.hash("sha256") }) })
        .parse(await response.json()).result.reviewToken;
    }),
  );
  const results = await Promise.all(
    selections.map((selection, index) =>
      op("tancommerceReserveMarketplaceRefund", {
        token: grantedStaff,
        method: "POST",
        input: {
          orderId,
          selection,
          requestId: randomUUID(),
          exposureAcknowledged: true,
          reviewToken: reviews[index],
        },
      }),
    ),
  );
  expect(results.filter((response) => response.status === 200)).toHaveLength(1);
  const rows = (await listAs(context, { collection: "marketplace_refund_ledger" })).items;
  expect(
    z.object({ entries: z.array(z.unknown()) }).parse(rows[0]?.doc.ledger).entries,
  ).toHaveLength(1);
});

it("enforces the review token when an operation is invoked directly", async () => {
  const orderId = await paidMarketplaceOrder();
  const operation = marketplaceRefundOps({ authorize: async () => true })[0];
  const ctx: CmsOpContext = {
    actor: "api",
    request: new Request(origin),
    access: publicContext(),
    session: {
      isAuthenticated: true,
      isAdmin: true,
      role: "admin",
      user: { id: "staff" },
      permissions: [],
    },
  };
  await expect(
    operation.run(
      // @ts-expect-error Runtime callers can omit a required token, and must still be rejected.
      { orderId, requestId: randomUUID(), exposureAcknowledged: true, selection: { kind: "full" } },
      ctx,
    ),
  ).rejects.toThrow();
  expect((await listAs(context, { collection: "marketplace_refund_ledger" })).items).toHaveLength(
    0,
  );
});

it("requires scoped staff authorization and reserves only explicitly selected seller units", async () => {
  const orderId = await paidMarketplaceOrder();
  const input = {
    orderId,
    requestId: randomUUID(),
    exposureAcknowledged: true,
    reviewToken: "0".repeat(64),
    selection: {
      kind: "partial" as const,
      lines: [{ lineId: "sand", quantity: 1 }],
      shipping: 0,
      tax: 0,
    },
  };
  const call = (token: string | undefined, body = input) =>
    op("tancommerceReserveMarketplaceRefund", { token, input: body, method: "POST" });
  for (const token of [undefined, owner, editor, staff]) {
    expect((await call(token)).status).not.toBe(200);
  }
  expect((await listAs(context, { collection: "marketplace_refund_ledger" })).items).toHaveLength(
    0,
  );
  refundGrant.mockImplementation(
    async ({ session, orderId: target, selection }) =>
      session.user?.id === "grantedStaff" &&
      target === orderId &&
      selection.kind === "partial" &&
      selection.lines.every((line) => line.lineId === "sand"),
  );
  const review = await op("tancommercePreviewMarketplaceRefund", {
    token: grantedStaff,
    input: { orderId, selection: input.selection },
  });
  input.reviewToken = z
    .object({ result: z.object({ reviewToken: z.hash("sha256") }) })
    .parse(await review.json()).result.reviewToken;
  expect(
    (
      await call(grantedStaff, {
        ...input,
        selection: { ...input.selection, lines: [{ lineId: "slate", quantity: 1 }] },
      })
    ).status,
  ).not.toBe(200);
  expect((await call(grantedStaff, { ...input, exposureAcknowledged: false })).status).not.toBe(
    200,
  );
  expect(
    (
      await op("tancommerceReserveMarketplaceRefund", {
        token: grantedStaff,
        input: { ...input, actor: "admin" },
        method: "POST",
      })
    ).status,
  ).not.toBe(200);
  let typedDenied = false;
  try {
    await typedClient(owner).call("tancommerceReserveMarketplaceRefund", input);
  } catch {
    typedDenied = true;
  }
  expect(typedDenied).toBe(true);
  expect((await listAs(context, { collection: "marketplace_refund_ledger" })).items).toHaveLength(
    0,
  );
  const typedReservation = await typedClient(grantedStaff).call(
    "tancommerceReserveMarketplaceRefund",
    input,
  );
  expect(typedReservation).toMatchObject({
    status: "reserved",
    amount: 2300,
    currency: "USD",
    duplicate: false,
  });
  const first = await call(grantedStaff);
  expect(first.status).toBe(200);
  expect(await first.json()).toMatchObject({
    result: { status: "reserved", amount: 2300, currency: "USD", duplicate: true },
  });
  expect(await (await call(grantedStaff)).json()).toMatchObject({ result: { duplicate: true } });
  expect(
    await typedClient(grantedStaff).call("tancommerceReserveMarketplaceRefund", input),
  ).toMatchObject({ duplicate: true });
  expect((await call(grantedStaff, { ...input, requestId: randomUUID() })).status).not.toBe(200);
}, 20_000);

it("does not silently skip a corrupt refund recovery ledger", async () => {
  const orderId = await paidMarketplaceOrder();
  await reserveMarketplaceRefund({
    orderId,
    requestId: randomUUID(),
    actor: "staff",
    exposureAcknowledged: true,
    selection: { kind: "full" },
  });
  const row = (await listAs(context, { collection: "marketplace_refund_ledger" })).items[0];
  await commitDocument(
    "marketplace_refund_ledger",
    row.id,
    { ...row.doc, ledger: {} },
    { ctx: context },
  );
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_fixture");
  await expect(
    recoverStripeMarketplaceRefunds({
      scope: { marketplace: "market-a", account: "acct_platform", environment: "test" },
    }),
  ).rejects.toThrow("ledger");
});

it("rejects impossible refund dispatch states before any provider action", async () => {
  const orderId = await paidMarketplaceOrder();
  const requestId = randomUUID();
  await reserveMarketplaceRefund({
    orderId,
    requestId,
    actor: "staff",
    exposureAcknowledged: true,
    selection: { kind: "partial", lines: [{ lineId: "sand", quantity: 1 }], shipping: 0, tax: 0 },
  });
  const claim = await claimMarketplaceRefundDispatch({ orderId, requestId });
  if (claim.status !== "claimed") {
    throw new Error("claim failed");
  }
  const row = (await listAs(context, { collection: "marketplace_refund_dispatch" })).items[0];
  const dispatch = z.record(z.string(), z.unknown()).parse(row.doc.dispatch);
  await commitDocument(
    "marketplace_refund_dispatch",
    row.id,
    { ...row.doc, dispatch: { ...dispatch, refundId: "re_forged" } },
    { ctx: context },
  );
  await expect(
    markMarketplaceRefundUnknown({ orderId, requestId, token: claim.token }),
  ).rejects.toThrow("inconsistent");
});

it("shows an authorized operator the refund state and unrecovered seller exposure", async () => {
  const orderId = await paidMarketplaceOrder();
  const requestId = randomUUID();
  const selection = {
    kind: "partial" as const,
    lines: [{ lineId: "sand", quantity: 1 }],
    shipping: 0,
    tax: 0,
  };
  await reserveMarketplaceRefund({
    orderId,
    requestId,
    actor: "grantedStaff",
    exposureAcknowledged: true,
    selection,
  });
  const claim = await claimMarketplaceRefundDispatch({ orderId, requestId });
  if (claim.status !== "claimed") {
    throw new Error("claim failed");
  }
  expect(await markMarketplaceRefundUnknown({ orderId, requestId, token: claim.token })).toBe(true);
  refundGrant.mockImplementation(
    async ({ session, orderId: requested }) =>
      session.user?.id === "grantedStaff" && requested === orderId,
  );
  for (const token of [undefined, owner, editor, staff]) {
    expect(
      (await op("tancommerceGetMarketplaceRefund", { token, input: { orderId, requestId } }))
        .status,
    ).not.toBe(200);
  }
  const response = await op("tancommerceGetMarketplaceRefund", {
    token: grantedStaff,
    input: { orderId, requestId },
  });
  expect(response.status).toBe(200);
  const httpResult = z.object({ result: z.unknown() }).parse(await response.json()).result;
  expect(httpResult).toMatchObject({
    requestId,
    status: "unknown",
    amount: 2300,
    currency: "USD",
    exposureAcknowledged: true,
    sellerRecovery: [{ sellerId: "a", recovery: 1610 }],
  });
  expect(
    await typedClient(grantedStaff).call("tancommerceGetMarketplaceRefund", { orderId, requestId }),
  ).toEqual(httpResult);
  expect(refundGrant).toHaveBeenCalledWith(expect.objectContaining({ orderId, selection }));
});

it("rejects cross-origin and unallocated partial refund requests", async () => {
  const orderId = await paidMarketplaceOrder();
  refundGrant.mockResolvedValue(true);
  const input = {
    orderId,
    requestId: randomUUID(),
    exposureAcknowledged: true,
    reviewToken: "0".repeat(64),
    selection: { kind: "partial", lines: [{ lineId: "sand", quantity: 1 }], shipping: 0, tax: 0 },
  };
  expect(
    (
      await op("tancommerceReserveMarketplaceRefund", {
        token: grantedStaff,
        input,
        method: "POST",
        requestOrigin: "https://attacker.example",
      })
    ).status,
  ).not.toBe(200);
  expect(
    (
      await op("tancommerceReserveMarketplaceRefund", {
        token: grantedStaff,
        input: { ...input, selection: { kind: "partial", amount: 2300 } },
        method: "POST",
      })
    ).status,
  ).not.toBe(200);
  expect((await listAs(context, { collection: "marketplace_refund_ledger" })).items).toHaveLength(
    0,
  );
}, 20_000);

it("freezes the authorized actor and refund selection across host callbacks", async () => {
  const orderId = await paidMarketplaceOrder();
  const input = {
    orderId,
    requestId: randomUUID(),
    exposureAcknowledged: true,
    reviewToken: "0".repeat(64),
    selection: {
      kind: "partial" as const,
      lines: [{ lineId: "sand", quantity: 1 }],
      shipping: 0,
      tax: 0,
    },
  };
  refundGrant.mockImplementation(async ({ session, selection }) => {
    if (session.user) {
      session.user.id = "different-actor";
    }
    if (selection.kind === "partial") {
      selection.lines[0].lineId = "slate";
    }
    return true;
  });
  const review = await op("tancommercePreviewMarketplaceRefund", {
    token: grantedStaff,
    input: { orderId, selection: input.selection },
  });
  input.reviewToken = z
    .object({ result: z.object({ reviewToken: z.hash("sha256") }) })
    .parse(await review.json()).result.reviewToken;
  const response = await op("tancommerceReserveMarketplaceRefund", {
    token: grantedStaff,
    input,
    method: "POST",
  });
  expect(response.status).toBe(200);
  const record = (await listAs(context, { collection: "marketplace_refund_ledger" })).items[0];
  expect(record.doc.ledger).toMatchObject({
    entries: [{ actor: "grantedStaff", selection: { lines: [{ lineId: "sand" }] } }],
  });
}, 20_000);

it("does not expose the refund reservation to agents or enable it without configuration", async () => {
  const operations = marketplaceRefundOps({ authorize: async () => true });
  expect(operations.every((operation) => !operation.agent)).toBe(true);
  expect(
    createCartOps("tancommerce", () => null, true).some(
      (operation) => operation.name === "tancommerceReserveMarketplaceRefund",
    ),
  ).toBe(false);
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
    operations[3].run({ orderId: "order", requestId: randomUUID() }, ctx),
  ).rejects.toThrow("access");
  await expect(
    operations[4].run({ orderId: "order", requestId: randomUUID() }, ctx),
  ).rejects.toThrow("access");
  await expect(
    operations[0].run(
      {
        orderId: "order",
        requestId: randomUUID(),
        exposureAcknowledged: true,
        reviewToken: "0".repeat(64),
        selection: { kind: "full" },
      },
      ctx,
    ),
  ).rejects.toThrow("access");
});

it.skipIf(!process.env.TANCOMMERCE_TEST_POSTGRES_URL)(
  "restocks a zero-paid return once across concurrent PostgreSQL transactions",
  async () => {
    const orderId = await paidMarketplaceOrder(true);
    const requestId = randomUUID();
    await reserveMarketplaceRefund({
      orderId,
      requestId,
      actor: "staff",
      exposureAcknowledged: false,
      selection: { kind: "partial", lines: [{ lineId: "sand", quantity: 1 }], shipping: 0, tax: 0 },
    });
    const before = await getAs(context, { collection: "product_variant", id: "sand" });
    if (!before) {
      throw new Error("variant missing");
    }
    const storage = await getStorage();
    const transaction = storage.transaction.bind(storage);
    const transactions = new Set<StorageOps>();
    let release: (() => void) | undefined;
    const overlapping = new Promise<void>((resolve) => {
      release = resolve;
    });
    storage.transaction = (run) =>
      transaction(async (tx) => {
        if (transactions.size < 2) {
          transactions.add(tx);
          if (transactions.size === 2) {
            release?.();
          }
          await overlapping;
        }
        return run(tx);
      });
    try {
      const input = { orderId, requestId, actor: "staff", authorize: async () => true };
      const results = await Promise.all([
        restockMarketplaceRefund(input),
        restockMarketplaceRefund(input),
      ]);
      expect(transactions.size).toBe(2);
      expect(results.filter((result) => !result.duplicate)).toHaveLength(1);
      expect(results.filter((result) => result.duplicate)).toHaveLength(1);
    } finally {
      storage.transaction = transaction;
    }
    expect(await getAs(context, { collection: "product_variant", id: "sand" })).toMatchObject({
      doc: { inventory: Number(before.doc.inventory) + 1 },
    });
  },
  30_000,
);

it.skipIf(!process.env.TANCOMMERCE_TEST_POSTGRES_URL)(
  "allows one refund dispatch claim across overlapping PostgreSQL transactions",
  async () => {
    const orderId = await paidMarketplaceOrder();
    const requestId = randomUUID();
    await reserveMarketplaceRefund({
      orderId,
      requestId,
      actor: "staff-one",
      exposureAcknowledged: true,
      selection: { kind: "partial", lines: [{ lineId: "sand", quantity: 1 }], shipping: 0, tax: 0 },
    });
    const storage = await getStorage();
    const transaction = storage.transaction.bind(storage);
    const transactions = new Set<StorageOps>();
    let release: (() => void) | undefined;
    const overlapping = new Promise<void>((resolve) => {
      release = resolve;
    });
    storage.transaction = (run) =>
      transaction(async (tx) => {
        if (transactions.size < 2) {
          transactions.add(tx);
          if (transactions.size === 2) {
            release?.();
          }
          await overlapping;
        }
        return run(tx);
      });
    try {
      const claims = await Promise.all([
        claimMarketplaceRefundDispatch({ orderId, requestId }),
        claimMarketplaceRefundDispatch({ orderId, requestId }),
      ]);
      expect(transactions.size).toBe(2);
      expect(claims.filter((claim) => claim.status === "claimed")).toHaveLength(1);
      expect(claims.filter((claim) => claim.status === "needs_reconciliation")).toHaveLength(1);
    } finally {
      storage.transaction = transaction;
    }
  },
  30_000,
);

it.skipIf(!process.env.TANCOMMERCE_TEST_POSTGRES_URL)(
  "reserves the last seller unit once across overlapping PostgreSQL transactions",
  async () => {
    const orderId = await paidMarketplaceOrder();
    const input = {
      orderId,
      actor: "staff-one",
      exposureAcknowledged: true,
      selection: {
        kind: "partial" as const,
        lines: [{ lineId: "sand", quantity: 1 }],
        shipping: 0,
        tax: 0,
      },
    };
    const storage = await getStorage();
    const transaction = storage.transaction.bind(storage);
    const transactions = new Set<StorageOps>();
    let release: (() => void) | undefined;
    const overlapping = new Promise<void>((resolve) => {
      release = resolve;
    });
    storage.transaction = (run) =>
      transaction(async (tx) => {
        if (transactions.size < 2) {
          transactions.add(tx);
          if (transactions.size === 2) {
            release?.();
          }
          await overlapping;
        }
        return run(tx);
      });
    try {
      const results = await Promise.allSettled([
        reserveMarketplaceRefund({ ...input, requestId: randomUUID() }),
        reserveMarketplaceRefund({ ...input, requestId: randomUUID() }),
      ]);
      expect(transactions.size).toBe(2);
      expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
      expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
      const rows = (await listAs(context, { collection: "marketplace_refund_ledger" })).items;
      expect(rows).toHaveLength(1);
      expect(
        z.object({ entries: z.array(z.unknown()) }).parse(rows[0]?.doc.ledger).entries,
      ).toHaveLength(1);
    } finally {
      storage.transaction = transaction;
    }
  },
  30_000,
);
