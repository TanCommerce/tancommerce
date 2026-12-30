import { calculateMarketplaceRefund } from "../src/marketplace-refund-allocation.ts";
import type {
  CheckoutAdjustmentResolution,
  MarketplaceCheckoutConfig,
  StripeCheckoutOptions,
} from "../src/types.ts";
import { randomUUID } from "node:crypto";
import {
  commitDocument,
  getAs,
  getStorage,
  listAs,
  publicContext,
  runEventDispatch,
} from "@tanstack/cms-core/server";
import type { CmsOpContext } from "@tanstack/cms-core";
import type { StorageOps } from "@tanstack/cms-core/storage";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import { setMailAdapter } from "../src/mail.ts";
import { getCheckoutQuote } from "../src/checkout-quote.ts";
import { applyCouponToCart } from "../src/coupon.ts";
import { createCartOps } from "../src/cart.ts";
import {
  calculateCheckoutTax,
  processStripeMarketplaceOrder,
  processStripeMarketplaceSellerMovement,
  recoverStripeMarketplaceOrders,
  refreshStripeMarketplaceSellerCapability,
  processStripeMarketplaceRefund,
  recordStripeMarketplaceSellerRecovery,
  recoverStripeMarketplaceRefunds,
} from "../src/index.ts";
import { confirmCheckout } from "../src/checkout-store.ts";
import {
  beginSellerOnboarding,
  bindStripeMarketplaceDestinations,
  completeSellerOnboarding,
  prepareStripeMarketplaceDestinations,
  readStripeMarketplaceRouting,
  refreshStripeSellerCapability,
} from "../src/marketplace-onboarding.ts";
import {
  checkoutEvent,
  checkoutReportOrders,
  context,
  disputeRecipients,
  marketplaceDisputeRecipients,
  op,
  origin,
  owner,
  otherShopper,
  setItem,
  staff,
  stripeFixture,
  stripeMarketplaceSubjects,
  resolveStripeCustomerId,
  webhook,
  webhookSecret,
} from "./checkout-fixture.ts";
import { startStripeMarketplaceCheckout } from "../src/checkout-start.ts";
import {
  recordMarketplaceFulfillment,
  revokeMarketplaceFulfillment,
} from "../src/marketplace-fulfillment.ts";
import {
  claimStripeSellerMovement,
  dispatchClaimedStripeSellerMovement,
  reconcileStripeSellerMovement,
  recoverStripeSellerMovementClaim,
} from "../src/marketplace-stripe-movement.ts";
import {
  previewMarketplaceRefund,
  reserveMarketplaceRefund,
} from "../src/marketplace-refund-reservation.ts";
import { marketplaceRecoveryOps } from "../src/marketplace-recovery-ops.ts";
import { marketplaceSellerOrderOps } from "../src/marketplace-seller-order-ops.ts";
import {
  claimMarketplaceRefundDispatch,
  dispatchClaimedStripeMarketplaceRefund,
  markMarketplaceRefundUnknown,
  reconcileStripeMarketplaceRefund,
  recoverStripeMarketplaceRefundClaim,
} from "../src/marketplace-refund-dispatch.ts";

const scope = { marketplace: "market-a", account: "acct_platform", environment: "test" } as const;
const sellerSubjects = [
  { sellerId: "a", sellerSubject: "user-a" },
  { sellerId: "b", sellerSubject: "user-b" },
];
afterEach(() => {
  setMailAdapter(null);
  vi.unstubAllGlobals();
});

async function setup() {
  await setItem(owner, "sand", 1);
  await setItem(owner, "slate", 1);
  const pricing = {
    request: new Request(origin),
    marketplace: {
      lockForCheckout: async () => {},
      resolve: async () => ({
        marketplaceId: "market-a",
        policyRevision: "v1",
        defaultCommissionBps: 3000,
        feeBearer: "platform" as const,
        routing: "fulfillment" as const,
        lines: [
          { variantId: "sand", sellerId: "a" },
          { variantId: "slate", sellerId: "b" },
        ],
        discounts: [],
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
  await prepareMarketplaceSellers();
  return attempt.id;
}

async function prepareMarketplaceSellers() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (value: string | Request | URL) => {
      const url = new URL(
        typeof value === "string" ? value : "url" in value ? value.url : value.href,
      );
      if (url.pathname === "/v1/account") {
        return Response.json({ id: "acct_platform", object: "account" });
      }
      const id = url.pathname.split("/").at(-1);
      return Response.json({
        id,
        object: "v2.core.account",
        livemode: false,
        closed: false,
        applied_configurations: ["recipient"],
        identity: { country: "US" },
        defaults: { currency: "usd" },
        configuration: {
          recipient: {
            applied: true,
            capabilities: { stripe_balance: { stripe_transfers: { status: "active" } } },
          },
        },
      });
    }),
  );
  for (const seller of sellerSubjects) {
    const identity = { scope, providerId: "stripe", ...seller, currency: "USD" };
    const challenge = await beginSellerOnboarding({
      ...identity,
      actor: "staff",
      expiresInMs: 60_000,
    });
    expect(
      (
        await completeSellerOnboarding({
          ...identity,
          token: challenge.token,
          verify: async () => ({
            providerAccountRef: `acct_seller${seller.sellerId}`,
            country: "US",
            currency: "USD",
            proofId: `proof-${seller.sellerId}`,
          }),
        })
      ).status,
    ).toBe("associated");
    expect(
      (await refreshStripeSellerCapability({ ...identity, secretKey: "sk_test_fixture" })).status,
    ).toBe("capability_active");
  }
}

async function paidMarketplace(confirmedCheckoutId?: string) {
  const checkoutId = confirmedCheckoutId ?? (await setup());
  const args = { checkoutId, scope, resolveSellerSubjects: async () => sellerSubjects };
  expect(await bindStripeMarketplaceDestinations(args)).toMatchObject({ status: "bound" });
  const stripe = stripeFixture();
  stripe.settings.account = "acct_platform";
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", webhookSecret);
  await startStripeMarketplaceCheckout(
    "tancommerce",
    "shopper:first",
    checkoutId,
    { successUrl: origin + "/success", cancelUrl: origin + "/cancel" },
    args,
  );
  const session = [...stripe.created.values()][0];
  if (!session) {
    throw new Error("missing session");
  }
  stripe.capture(session);
  expect((await webhook(checkoutEvent("evt_movement", session))).status).toBe(204);
  return { checkoutId, stripe };
}
const sellerSubject = async ({ sellerId }: { sellerId: string }) =>
  sellerSubjects.find((seller) => seller.sellerId === sellerId)?.sellerSubject ?? null;
const startHttp = (
  token: string,
  input: { checkoutId: string; amount?: number; recipientId?: string },
  requestOrigin = origin,
) => op("tancommerceStartCheckout", { method: "POST", token, input, requestOrigin });

it("shows only the verified seller's lines and allocation, and denies seller or marketplace substitution", async () => {
  const { checkoutId } = await paidMarketplace();
  const [getOrder, listOrders] = marketplaceSellerOrderOps({
    resolveSellerId: async ({ session }) =>
      session.user?.id === "user-a" ? "a" : session.user?.id === "user-b" ? "b" : null,
    authorize: async ({ session, sellerId, marketplaceId }) =>
      session.user?.id === `user-${sellerId}` && marketplaceId === "market-a",
    listAuthorizedOrders: async ({ session, sellerId }) =>
      session.user?.id === `user-${sellerId}`
        ? {
            orderIds: [checkoutId, `checkout-${"a".repeat(64)}`],
            nextCursor: "seller-bound-cursor",
          }
        : { orderIds: [], nextCursor: null },
  });
  const ctx: CmsOpContext = {
    actor: "api",
    request: new Request(origin),
    access: publicContext(),
    session: {
      isAuthenticated: true,
      isAdmin: false,
      role: "seller",
      user: { id: "user-a" },
      permissions: [],
    },
  };
  const own = await getOrder.run({ orderId: checkoutId, sellerId: "a" }, ctx);
  expect(own).toStrictEqual({
    orderId: checkoutId,
    marketplaceId: "market-a",
    sellerId: "a",
    currency: "USD",
    allocationStatus: "allocated",
    sellerShare: 1610,
    transfer: { status: "no_recorded_transfer" },
    lines: [{ lineId: "sand", quantity: 1, unitAmount: 2300, commission: 690, sellerShare: 1610 }],
  });
  expect(await listOrders.run({ sellerId: "a" }, ctx)).toEqual({
    items: [own],
    nextCursor: "seller-bound-cursor",
  });
  expect(await listOrders.run({}, ctx)).toEqual({
    items: [own],
    nextCursor: "seller-bound-cursor",
  });
  await expect(listOrders.run({ sellerId: "b" }, ctx)).rejects.toThrow("access");
  await expect(
    listOrders.run(
      {},
      {
        ...ctx,
        session: { ...ctx.session, user: { id: "unknown-seller" } },
      },
    ),
  ).rejects.toThrow("access");
  const [, revokedList] = marketplaceSellerOrderOps({
    listAuthorizedOrders: async () => ({ orderIds: [checkoutId], nextCursor: null }),
    authorize: async () => false,
  });
  expect(await revokedList.run({ sellerId: "a" }, ctx)).toEqual({ items: [], nextCursor: null });
  await expect(getOrder.run({ orderId: checkoutId, sellerId: "b" }, ctx)).rejects.toThrow("access");
  await expect(
    getOrder.run({ orderId: checkoutId, sellerId: "a" }, { ...ctx, actor: "mcp" }),
  ).rejects.toThrow("access");
  const wrongTenant = marketplaceSellerOrderOps({
    authorize: async ({ marketplaceId }) => marketplaceId === "market-b",
  })[0];
  await expect(wrongTenant.run({ orderId: checkoutId, sellerId: "a" }, ctx)).rejects.toThrow(
    "not found",
  );
});

it("rechecks scoped staff permission after Stripe verification and before settlement effects", async () => {
  const checkoutId = await setup();
  const binding = { checkoutId, scope, resolveSellerSubjects: async () => sellerSubjects };
  const stripe = stripeFixture();
  stripe.settings.account = "acct_platform";
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", webhookSecret);
  await startStripeMarketplaceCheckout(
    "tancommerce",
    "shopper:first",
    checkoutId,
    { successUrl: origin + "/success", cancelUrl: origin + "/cancel" },
    binding,
  );
  const session = [...stripe.created.values()][0];
  if (!session) {
    throw new Error("session missing");
  }
  stripe.capture(session, { transfer_group: null });
  expect((await webhook(checkoutEvent("evt_scopedretry", session))).status).toBe(503);
  const confirmation = (await listAs(context, { collection: "payment_confirmation" })).items[0];
  expect(confirmation?.doc.processingState).toBe("pending");
  stripe.capture(session);
  let calls = 0;
  let revoke = true;
  const [, retry] = marketplaceRecoveryOps({
    listAuthorizedTargets: async () => ({ targetIds: [confirmation.id], nextCursor: null }),
    authorize: async ({ checkoutId: target, action }) =>
      target === checkoutId && action === "retry" && (++calls < 3 || !revoke),
  });
  const ctx: CmsOpContext = {
    actor: "api",
    request: new Request(origin),
    access: publicContext(),
    session: {
      isAuthenticated: true,
      isAdmin: false,
      role: "staff",
      user: { id: "staff" },
      permissions: [],
    },
  };
  await expect(retry.run({ kind: "payment", targetId: confirmation.id }, ctx)).rejects.toThrow(
    "not found",
  );
  expect(calls).toBe(3);
  expect(await getAs(context, { collection: "order", id: checkoutId })).toBeNull();
  expect((await getAs(context, { collection: "product_variant", id: "sand" }))?.doc.inventory).toBe(
    4,
  );
  revoke = false;
  expect(await retry.run({ kind: "payment", targetId: confirmation.id }, ctx)).toMatchObject({
    processingState: "processed",
  });
  expect((await getAs(context, { collection: "order", id: checkoutId }))?.doc.paymentStatus).toBe(
    "paid",
  );
});

it.each([false, true])(
  "dispatches one reserved Stripe refund and reconciles a lost response (lost=%s)",
  async (lost) => {
    const { checkoutId } = await paidMarketplace();
    const requestId = randomUUID();
    await reserveMarketplaceRefund({
      orderId: checkoutId,
      requestId,
      actor: "staff",
      exposureAcknowledged: true,
      selection: { kind: "partial", lines: [{ lineId: "sand", quantity: 1 }], shipping: 0, tax: 0 },
    });
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_fixture");
    expect(
      await processStripeMarketplaceRefund({
        orderId: checkoutId,
        requestId,
        scope: { ...scope, marketplace: "other" },
      }),
    ).toEqual({ status: "ineligible" });
    expect(
      (await listAs(context, { collection: "marketplace_refund_dispatch" })).items,
    ).toHaveLength(0);
    const claim = await claimMarketplaceRefundDispatch({ orderId: checkoutId, requestId });
    if (claim.status !== "claimed") {
      throw new Error("refund claim failed");
    }
    const attempt = await getAs(context, { collection: "checkout_attempt", id: checkoutId });
    if (!attempt) {
      throw new Error("attempt missing");
    }
    const route = readStripeMarketplaceRouting(attempt.doc, checkoutId, scope);
    const order = await getAs(context, { collection: "order", id: checkoutId });
    const paymentIntentId = z.string().parse(order?.doc.stripePaymentIntentId);
    let posts = 0;
    const refund = {
      id: "re_123",
      object: "refund",
      charge: "ch_123",
      payment_intent: paymentIntentId,
      created: 1_797_360_000,
      amount: 2300,
      currency: "usd",
      status: "succeeded",
      metadata: { tancommerceRefundRequest: claim.requestKey },
    };
    const refundRequests: Array<{ idempotencyKey: string | null; amount: string | null }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (value: string | Request | URL, init?: RequestInit) => {
        const url = new URL(
          typeof value === "string" ? value : "url" in value ? value.url : value.href,
        );
        if (url.pathname === "/v1/account") {
          return Response.json({ id: "acct_platform", object: "account" });
        }
        if (url.pathname.startsWith("/v1/payment_intents/")) {
          return Response.json({
            id: paymentIntentId,
            object: "payment_intent",
            livemode: false,
            status: "succeeded",
            amount_received: 4600,
            currency: "usd",
            transfer_group: route.transferGroup,
            latest_charge: "ch_123",
          });
        }
        if (url.pathname === "/v1/charges/ch_123") {
          return Response.json({
            id: "ch_123",
            object: "charge",
            livemode: false,
            paid: true,
            captured: true,
            amount_captured: 4600,
            amount_refunded: 0,
            currency: "usd",
            payment_intent: paymentIntentId,
            transfer_data: null,
          });
        }
        if (url.pathname === "/v1/refunds" && init?.method === "POST") {
          posts++;
          const body = new URLSearchParams(String(init.body));
          refundRequests.push({
            idempotencyKey: new Headers(init.headers).get("idempotency-key"),
            amount: body.get("amount"),
          });
          if (lost) {
            throw new Error("response lost");
          }
          return Response.json(refund);
        }
        if (url.pathname === "/v1/refunds" && init?.method !== "POST") {
          return Response.json({ object: "list", data: [refund], has_more: false });
        }
        return new Response(null, { status: 404 });
      }),
    );
    const args = {
      orderId: checkoutId,
      requestId,
      scope,
      token: claim.token,
      secretKey: "sk_test_fixture",
    };
    const outcomes = await Promise.all([
      dispatchClaimedStripeMarketplaceRefund(args),
      dispatchClaimedStripeMarketplaceRefund(args),
    ]);
    expect(refundRequests).toEqual([{ idempotencyKey: claim.requestKey, amount: "2300" }]);
    expect(outcomes).toContainEqual(
      lost
        ? { status: "unknown" }
        : {
            status: "observed",
            refundId: "re_123",
            providerStatus: "succeeded",
            providerCreatedAt: 1_797_360_000_000,
          },
    );
    expect(outcomes).toContainEqual({ status: "needs_reconciliation" });
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_fixture");
    expect(await processStripeMarketplaceRefund({ orderId: checkoutId, requestId, scope })).toEqual(
      {
        status: "observed",
        refundId: "re_123",
        providerStatus: "succeeded",
        providerCreatedAt: 1_797_360_000_000,
      },
    );
    expect(await getAs(context, { collection: "order", id: checkoutId })).toMatchObject({
      doc: { paymentStatus: "partially_refunded", marketplaceRefundedAmount: 2300 },
    });
    expect(
      await recoverStripeMarketplaceOrders({ scope, resolveSellerSubject: sellerSubject }),
    ).toMatchObject({ items: [{ orderId: checkoutId, status: "processed" }] });
    expect(
      await (
        await op("tancommerceGetCheckoutStatus", { token: owner, input: { checkoutId } })
      ).json(),
    ).toMatchObject({ result: { orderId: checkoutId, paymentStatus: "partially_refunded" } });
    const beforeRecovery = (await listAs(context, { collection: "marketplace_refund_dispatch" }))
      .items[0]?.doc._revision;
    const secondRequest = randomUUID();
    await reserveMarketplaceRefund({
      orderId: checkoutId,
      requestId: secondRequest,
      actor: "staff",
      exposureAcknowledged: true,
      selection: {
        kind: "partial",
        lines: [{ lineId: "slate", quantity: 1 }],
        shipping: 0,
        tax: 0,
      },
    });
    const secondClaim = await claimMarketplaceRefundDispatch({
      orderId: checkoutId,
      requestId: secondRequest,
    });
    if (secondClaim.status !== "claimed") {
      throw new Error("second claim failed");
    }
    expect(
      await markMarketplaceRefundUnknown({
        orderId: checkoutId,
        requestId: secondRequest,
        token: secondClaim.token,
      }),
    ).toBe(true);
    const ledger = (await listAs(context, { collection: "marketplace_refund_ledger" })).items[0];
    expect(ledger).toBeDefined();
    const page = await recoverStripeMarketplaceRefunds({ scope, limit: 1 });
    expect(page).toEqual({
      items: [
        {
          orderId: checkoutId,
          requestId,
          status: "observed",
          refundId: "re_123",
          providerStatus: "succeeded",
          providerCreatedAt: 1_797_360_000_000,
        },
      ],
      nextCursor: { ledgerId: ledger.id, offset: 1 },
    });
    const secondPage = await recoverStripeMarketplaceRefunds({
      scope,
      limit: 1,
      cursor: page.nextCursor!,
    });
    expect(secondPage).toEqual({
      items: [{ orderId: checkoutId, requestId: secondRequest, status: "needs_reconciliation" }],
      nextCursor: { ledgerId: ledger.id, offset: 2 },
    });
    expect(
      await recoverStripeMarketplaceRefunds({ scope, limit: 1, cursor: secondPage.nextCursor! }),
    ).toEqual({ items: [], nextCursor: null });
    expect(
      await recoverStripeMarketplaceRefunds({
        scope: { ...scope, marketplace: "other" },
        limit: 1,
      }),
    ).toEqual({ items: [], nextCursor: null });
    await expect(
      recoverStripeMarketplaceRefunds({ scope, cursor: { ledgerId: ledger.id, offset: 3 } }),
    ).rejects.toThrow("ledger");
    expect(
      (await listAs(context, { collection: "marketplace_refund_dispatch" })).items.find(
        (row) => row.doc.dispatch && JSON.stringify(row.doc.dispatch).includes(requestId),
      )?.doc._revision,
    ).toBe(beforeRecovery);
    expect(
      await reconcileStripeMarketplaceRefund({
        orderId: checkoutId,
        requestId,
        scope,
        secretKey: "sk_test_fixture",
      }),
    ).toEqual({
      status: "observed",
      refundId: "re_123",
      providerStatus: "succeeded",
      providerCreatedAt: 1_797_360_000_000,
    });
    refund.status = "failed";
    expect(
      await reconcileStripeMarketplaceRefund({
        orderId: checkoutId,
        requestId,
        scope,
        secretKey: "sk_test_fixture",
      }),
    ).toEqual({
      status: "observed",
      refundId: "re_123",
      providerStatus: "failed",
      providerCreatedAt: 1_797_360_000_000,
    });
    expect(await getAs(context, { collection: "order", id: checkoutId })).toMatchObject({
      doc: { paymentStatus: "paid", marketplaceRefundedAmount: 0 },
    });
    refund.status = "succeeded";
    expect(
      await reconcileStripeMarketplaceRefund({
        orderId: checkoutId,
        requestId,
        scope,
        secretKey: "sk_test_fixture",
      }),
    ).toEqual({
      status: "observed",
      refundId: "re_123",
      providerStatus: "succeeded",
      providerCreatedAt: 1_797_360_000_000,
    });
    expect(await dispatchClaimedStripeMarketplaceRefund(args)).toEqual({
      status: "needs_reconciliation",
    });
    expect(posts).toBe(1);
  },
  45_000,
);

it("sums concurrent confirmed refunds once and preserves both request identities", async () => {
  const { checkoutId } = await paidMarketplace();
  const requests = [randomUUID(), randomUUID()];
  for (const [index, lineId] of ["sand", "slate"].entries()) {
    await reserveMarketplaceRefund({
      orderId: checkoutId,
      requestId: requests[index],
      actor: "staff",
      exposureAcknowledged: true,
      selection: { kind: "partial", lines: [{ lineId, quantity: 1 }], shipping: 0, tax: 0 },
    });
  }
  const attempt = await getAs(context, { collection: "checkout_attempt", id: checkoutId });
  const order = await getAs(context, { collection: "order", id: checkoutId });
  if (!attempt || !order) {
    throw new Error("payment missing");
  }
  const route = readStripeMarketplaceRouting(attempt.doc, checkoutId, scope);
  const paymentIntentId = z.string().parse(order.doc.stripePaymentIntentId);
  const sent = new Set<string>();
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_fixture");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (value: string | Request | URL, init?: RequestInit) => {
      const url = new URL(
        typeof value === "string" ? value : "url" in value ? value.url : value.href,
      );
      if (url.pathname === "/v1/account") {
        return Response.json({ id: "acct_platform", object: "account" });
      }
      if (url.pathname.startsWith("/v1/payment_intents/")) {
        return Response.json({
          id: paymentIntentId,
          object: "payment_intent",
          livemode: false,
          status: "succeeded",
          amount_received: 4600,
          currency: "usd",
          transfer_group: route.transferGroup,
          latest_charge: "ch_123",
        });
      }
      if (url.pathname === "/v1/charges/ch_123") {
        return Response.json({
          id: "ch_123",
          object: "charge",
          livemode: false,
          paid: true,
          captured: true,
          amount_captured: 4600,
          amount_refunded: 0,
          currency: "usd",
          payment_intent: paymentIntentId,
          transfer_data: null,
        });
      }
      if (url.pathname === "/v1/refunds" && init?.method === "POST") {
        const key = new Headers(init.headers).get("idempotency-key") ?? "";
        sent.add(key);
        return Response.json({
          id: `re_${sent.size}`,
          object: "refund",
          charge: "ch_123",
          payment_intent: paymentIntentId,
          created: 1_797_360_000,
          amount: 2300,
          currency: "usd",
          status: "succeeded",
          metadata: { tancommerceRefundRequest: key },
        });
      }
      return new Response(null, { status: 404 });
    }),
  );
  const results = await Promise.all(
    requests.map((requestId) =>
      processStripeMarketplaceRefund({ orderId: checkoutId, requestId, scope }),
    ),
  );
  expect(
    results.every(
      (result) => result.status === "observed" && result.providerStatus === "succeeded",
    ),
  ).toBe(true);
  expect(sent.size).toBe(2);
  expect(await getAs(context, { collection: "order", id: checkoutId })).toMatchObject({
    doc: { paymentStatus: "refunded", marketplaceRefundedAmount: 4600 },
  });
});

it("marks the order refunded only after the full refund is confirmed", async () => {
  const { checkoutId } = await paidMarketplace();
  await recordMarketplaceFulfillment({
    orderId: checkoutId,
    sellerId: "a",
    actor: "staff",
    expectedRevision: 0,
    evidenceRevision: "v1",
    units: [{ lineId: "sand", quantity: 1 }],
  });
  const requestId = randomUUID();
  await reserveMarketplaceRefund({
    orderId: checkoutId,
    requestId,
    actor: "staff",
    exposureAcknowledged: true,
    selection: { kind: "full" },
  });
  const attempt = await getAs(context, { collection: "checkout_attempt", id: checkoutId });
  const order = await getAs(context, { collection: "order", id: checkoutId });
  if (!attempt || !order) {
    throw new Error("payment missing");
  }
  const route = readStripeMarketplaceRouting(attempt.doc, checkoutId, scope);
  const paymentIntentId = z.string().parse(order.doc.stripePaymentIntentId);
  let providerStatus = "pending";
  let refundKey = "";
  vi.stubGlobal(
    "fetch",
    vi.fn(async (value: string | Request | URL, init?: RequestInit) => {
      const url = new URL(
        typeof value === "string" ? value : "url" in value ? value.url : value.href,
      );
      if (url.pathname === "/v1/account") {
        return Response.json({ id: "acct_platform", object: "account" });
      }
      if (url.pathname.startsWith("/v1/payment_intents/")) {
        return Response.json({
          id: paymentIntentId,
          object: "payment_intent",
          livemode: false,
          status: "succeeded",
          amount_received: 4600,
          currency: "usd",
          transfer_group: route.transferGroup,
          latest_charge: "ch_123",
        });
      }
      if (url.pathname === "/v1/charges/ch_123") {
        return Response.json({
          id: "ch_123",
          object: "charge",
          livemode: false,
          paid: true,
          captured: true,
          amount_captured: 4600,
          amount_refunded: 0,
          currency: "usd",
          payment_intent: paymentIntentId,
          transfer_data: null,
        });
      }
      if (url.pathname === "/v1/refunds" && init?.method === "POST") {
        refundKey =
          new URLSearchParams(String(init.body)).get("metadata[tancommerceRefundRequest]") ?? "";
      }
      if (url.pathname === "/v1/refunds") {
        const refund = {
          id: "re_full",
          object: "refund",
          charge: "ch_123",
          payment_intent: paymentIntentId,
          created: 1_797_360_000,
          amount: 4600,
          currency: "usd",
          status: providerStatus,
          metadata: { tancommerceRefundRequest: refundKey },
        };
        return init?.method === "POST"
          ? Response.json(refund)
          : Response.json({ object: "list", data: [refund], has_more: false });
      }
      return new Response(null, { status: 404 });
    }),
  );
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_fixture");
  expect(await processStripeMarketplaceRefund({ orderId: checkoutId, requestId, scope })).toEqual({
    status: "observed",
    refundId: "re_full",
    providerStatus: "pending",
    providerCreatedAt: 1_797_360_000_000,
  });
  expect(await getAs(context, { collection: "order", id: checkoutId })).toMatchObject({
    doc: { paymentStatus: "paid", marketplaceRefundedAmount: 0 },
  });
  providerStatus = "succeeded";
  expect(await processStripeMarketplaceRefund({ orderId: checkoutId, requestId, scope })).toEqual({
    status: "observed",
    refundId: "re_full",
    providerStatus: "succeeded",
    providerCreatedAt: 1_797_360_000_000,
  });
  expect(
    await revokeMarketplaceFulfillment({
      orderId: checkoutId,
      sellerId: "a",
      actor: "staff",
      expectedRevision: 1,
    }),
  ).toMatchObject({ status: "revoked" });
  expect(
    await claimStripeSellerMovement({
      orderId: checkoutId,
      sellerId: "b",
      scope,
      resolveSellerSubject: sellerSubject,
    }),
  ).toEqual({ status: "ineligible" });
  expect(await getAs(context, { collection: "order", id: checkoutId })).toMatchObject({
    doc: { paymentStatus: "refunded", marketplaceRefundedAmount: 4600 },
  });
  expect(
    await (
      await op("tancommerceGetCheckoutStatus", { token: owner, input: { checkoutId } })
    ).json(),
  ).toMatchObject({ result: { orderId: checkoutId, paymentStatus: "refunded" } });
  expect(await processStripeMarketplaceRefund({ orderId: checkoutId, requestId, scope })).toEqual({
    status: "observed",
    refundId: "re_full",
    providerStatus: "succeeded",
    providerCreatedAt: 1_797_360_000_000,
  });
});

it("recovers a refund claim only when no provider request was sent", async () => {
  const { checkoutId } = await paidMarketplace();
  const requestId = randomUUID();
  await reserveMarketplaceRefund({
    orderId: checkoutId,
    requestId,
    actor: "staff",
    exposureAcknowledged: true,
    selection: { kind: "partial", lines: [{ lineId: "sand", quantity: 1 }], shipping: 0, tax: 0 },
  });
  const claim = await claimMarketplaceRefundDispatch({ orderId: checkoutId, requestId });
  if (claim.status !== "claimed") {
    throw new Error("claim failed");
  }
  const recovered = await recoverStripeMarketplaceRefundClaim({
    orderId: checkoutId,
    requestId,
    scope,
  });
  if (recovered.status !== "recovered") {
    throw new Error("recovery failed");
  }
  const attempt = await getAs(context, { collection: "checkout_attempt", id: checkoutId });
  const order = await getAs(context, { collection: "order", id: checkoutId });
  if (!attempt || !order) {
    throw new Error("payment missing");
  }
  const route = readStripeMarketplaceRouting(attempt.doc, checkoutId, scope);
  const paymentIntentId = z.string().parse(order.doc.stripePaymentIntentId);
  let posts = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (value: string | Request | URL, init?: RequestInit) => {
      const url = new URL(
        typeof value === "string" ? value : "url" in value ? value.url : value.href,
      );
      if (init?.method === "POST") {
        posts++;
      }
      if (url.pathname === "/v1/account") {
        return Response.json({ id: "acct_platform", object: "account" });
      }
      if (url.pathname.startsWith("/v1/payment_intents/")) {
        return Response.json({
          id: paymentIntentId,
          object: "payment_intent",
          livemode: false,
          status: "succeeded",
          amount_received: 4600,
          currency: "usd",
          transfer_group: route.transferGroup,
          latest_charge: "ch_123",
        });
      }
      if (url.pathname === "/v1/charges/ch_123") {
        return Response.json({
          id: "ch_123",
          object: "charge",
          livemode: false,
          paid: true,
          captured: true,
          amount_captured: 4600,
          amount_refunded: 0,
          currency: "usd",
          payment_intent: paymentIntentId,
          transfer_data: { destination: "acct_other" },
        });
      }
      return new Response(null, { status: 404 });
    }),
  );
  const args = {
    orderId: checkoutId,
    requestId,
    scope,
    secretKey: "sk_test_fixture",
    token: claim.token,
  };
  expect(await dispatchClaimedStripeMarketplaceRefund(args)).toEqual({ status: "ineligible" });
  expect(await dispatchClaimedStripeMarketplaceRefund({ ...args, token: recovered.token })).toEqual(
    { status: "not_started" },
  );
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_fixture");
  expect(await processStripeMarketplaceRefund({ orderId: checkoutId, requestId, scope })).toEqual({
    status: "not_started",
  });
  expect(posts).toBe(0);
});

it("starts a configured marketplace checkout for its shopper but not an agent", async () => {
  const checkoutId = await setup();
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_fixture");
  expect(
    await refreshStripeMarketplaceSellerCapability({
      scope,
      sellerId: "a",
      sellerSubject: "user-a",
      currency: "USD",
    }),
  ).toMatchObject({ status: "capability_active" });
  const stripe = stripeFixture();
  stripe.settings.account = "acct_platform";
  resolveStripeCustomerId.mockResolvedValue("cus_platform");
  const operations = createCartOps(
    "tancommerce",
    () => "shopper:first",
    true,
    {
      successUrl: origin + "/success",
      cancelUrl: origin + "/cancel",
      resolveStripeCustomerId,
    },
    {
      stripeMarketplace: {
        scope,
        resolveSellerSubjects: async () => sellerSubjects,
        recoveryScheduled: true,
      },
    },
  );
  const start = operations.find((operation) => operation.name === "tancommerceStartCheckout");
  if (!start) {
    throw new Error("missing checkout operation");
  }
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
  await expect(start.run({ checkoutId }, ctx)).rejects.toThrow("shopper");
  await expect(
    start.run(
      { checkoutId },
      { ...ctx, actor: "api", session: { ...ctx.session, scope: { apiKeyId: "key" } } },
    ),
  ).rejects.toThrow("shopper");
  expect(stripe.created.size).toBe(0);
  stripe.settings.recipientStatus = "restricted";
  await expect(start.run({ checkoutId }, { ...ctx, actor: "api" })).rejects.toThrow();
  expect(stripe.created.size).toBe(0);
  stripe.settings.recipientStatus = "active";
  const result = await start.run({ checkoutId }, { ...ctx, actor: "api" });
  expect(result).toMatchObject({ checkoutId, url: expect.stringMatching(/^https:/) });
  const attempt = await getAs(context, { collection: "checkout_attempt", id: checkoutId });
  if (!attempt) {
    throw new Error("missing attempt");
  }
  expect([...stripe.created.values()][0]?.transferGroup).toBe(
    readStripeMarketplaceRouting(attempt.doc, checkoutId, scope).transferGroup,
  );
  expect(resolveStripeCustomerId).not.toHaveBeenCalled();
  expect(stripe.creates[0]?.form.get("customer")).toBeNull();
});

it("does not settle a marketplace session with an unsupported payment method", async () => {
  const checkoutId = await setup();
  const args = { checkoutId, scope, resolveSellerSubjects: async () => sellerSubjects };
  const stripe = stripeFixture();
  stripe.settings.account = "acct_platform";
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", webhookSecret);
  await startStripeMarketplaceCheckout(
    "tancommerce",
    "shopper:first",
    checkoutId,
    { successUrl: origin + "/success", cancelUrl: origin + "/cancel" },
    args,
  );
  const session = [...stripe.created.values()][0];
  if (!session) {
    throw new Error("missing session");
  }
  session.payment_method_types = ["us_bank_account"];
  stripe.capture(session);
  expect((await webhook(checkoutEvent("evt_badmethod", session))).status).toBe(204);
  expect(await getAs(context, { collection: "order", id: checkoutId })).toBeNull();
});

it("starts marketplace checkout through the owner-scoped HTTP operation", async () => {
  const checkoutId = await setup();
  stripeMarketplaceSubjects.mockResolvedValue(sellerSubjects);
  const stripe = stripeFixture();
  stripe.settings.account = "acct_platform";
  expect((await startHttp(otherShopper, { checkoutId })).status).not.toBe(200);
  expect(
    (await startHttp(owner, { checkoutId, amount: 1, recipientId: "acct_attacker" })).status,
  ).not.toBe(200);
  expect((await startHttp(owner, { checkoutId }, "https://attacker.example")).status).not.toBe(200);
  expect(stripe.created.size).toBe(0);
  const response = await startHttp(owner, { checkoutId });
  expect(response.status).toBe(200);
  const body: unknown = await response.json();
  expect(body).toMatchObject({ result: { checkoutId, url: expect.stringMatching(/^https:/) } });
  expect(JSON.stringify(body)).not.toContain("acct_seller");
  expect(stripe.creates).toHaveLength(1);
  expect(stripe.creates[0]?.form.get("line_items[0][price_data][unit_amount]")).toBe("4600");
  expect(stripe.creates[0]?.form.get("allowed_payment_method_types[0]")).toBe("card");
});

it.each([false, true])(
  "persists one Stripe submission and does not replay an uncertain response (lost=%s)",
  async (lost) => {
    const { checkoutId } = await paidMarketplace();
    await recordMarketplaceFulfillment({
      orderId: checkoutId,
      sellerId: "a",
      actor: "staff",
      expectedRevision: 0,
      evidenceRevision: "v1",
      units: [{ lineId: "sand", quantity: 1 }],
    });
    const claim = await claimStripeSellerMovement({
      orderId: checkoutId,
      sellerId: "a",
      scope,
      resolveSellerSubject: sellerSubject,
    });
    if (claim.status !== "claimed") {
      throw new Error("claim failed");
    }
    const rows = (await listAs(context, { collection: "marketplace_seller_movement" })).items;
    const movement = z
      .object({ transferGroup: z.string(), paymentIntentId: z.string(), paymentAmount: z.number() })
      .parse(rows[0]?.doc.movement);
    let posts = 0;
    let reversedAmount = 0;
    const transferIdempotencyKeys: Array<string | null> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (value: string | Request | URL, init?: RequestInit) => {
        const url = new URL(
          typeof value === "string" ? value : "url" in value ? value.url : value.href,
        );
        if (url.pathname === "/v1/account") {
          return Response.json({ id: "acct_platform", object: "account" });
        }
        if (url.pathname.startsWith("/v1/payment_intents/")) {
          return Response.json({
            id: movement.paymentIntentId,
            object: "payment_intent",
            livemode: false,
            status: "succeeded",
            amount_received: movement.paymentAmount,
            currency: "usd",
            transfer_group: movement.transferGroup,
            latest_charge: "ch_123",
          });
        }
        if (url.pathname.startsWith("/v2/core/accounts/")) {
          return Response.json({
            id: "acct_sellera",
            object: "v2.core.account",
            livemode: false,
            closed: false,
            applied_configurations: ["recipient"],
            identity: { country: "US" },
            defaults: { currency: "usd" },
            configuration: {
              recipient: {
                applied: true,
                capabilities: { stripe_balance: { stripe_transfers: { status: "active" } } },
              },
            },
          });
        }
        if (url.pathname === "/v1/charges/ch_123") {
          return Response.json({
            id: "ch_123",
            object: "charge",
            livemode: false,
            paid: true,
            captured: true,
            amount_captured: movement.paymentAmount,
            amount_refunded: 0,
            currency: "usd",
            payment_intent: movement.paymentIntentId,
          });
        }
        if (url.pathname === "/v1/transfers" && init?.method !== "POST") {
          return Response.json({
            object: "list",
            has_more: false,
            data: [
              {
                id: "tr_123",
                object: "transfer",
                transfer_group: movement.transferGroup,
                metadata: { tancommerceMovementId: claim.movementId },
              },
            ],
          });
        }
        if (url.pathname === "/v1/transfers/tr_123") {
          return Response.json({
            id: "tr_123",
            object: "transfer",
            livemode: false,
            amount: 1610,
            amount_reversed: reversedAmount,
            reversed: reversedAmount === 1610,
            currency: "usd",
            destination: "acct_sellera",
            source_transaction: "ch_123",
            transfer_group: movement.transferGroup,
            metadata: { tancommerceMovementId: claim.movementId },
          });
        }
        if (url.pathname === "/v1/transfers" && init?.method === "POST") {
          posts++;
          transferIdempotencyKeys.push(new Headers(init.headers).get("idempotency-key"));
          if (lost) {
            throw new Error("response lost");
          }
          return Response.json({
            id: "tr_123",
            object: "transfer",
            livemode: false,
            amount: 1610,
            amount_reversed: 0,
            reversed: false,
            currency: "usd",
            destination: "acct_sellera",
            source_transaction: "ch_123",
            transfer_group: movement.transferGroup,
            metadata: { tancommerceMovementId: claim.movementId },
          });
        }
        return new Response(null, { status: 404 });
      }),
    );
    const args = {
      movementId: claim.movementId,
      token: claim.token,
      secretKey: "sk_test_fixture",
      resolveSellerSubject: sellerSubject,
    };
    expect(await dispatchClaimedStripeSellerMovement({ ...args, token: "a".repeat(64) })).toEqual({
      status: "ineligible",
    });
    const outcomes = await Promise.all([
      dispatchClaimedStripeSellerMovement(args),
      dispatchClaimedStripeSellerMovement(args),
    ]);
    expect(transferIdempotencyKeys).toEqual([claim.movementId]);
    expect(outcomes).toContainEqual(
      lost ? { status: "unknown" } : { status: "submitted", transferId: "tr_123" },
    );
    expect(outcomes).toContainEqual({ status: "needs_reconciliation" });
    expect(await dispatchClaimedStripeSellerMovement(args)).toEqual({
      status: "needs_reconciliation",
    });
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_fixture");
    expect(
      await processStripeMarketplaceSellerMovement({
        orderId: checkoutId,
        sellerId: "a",
        scope,
        resolveSellerSubject: sellerSubject,
      }),
    ).toEqual({ status: "observed", transferId: "tr_123", amountReversed: 0 });
    expect(
      await processStripeMarketplaceOrder({
        orderId: checkoutId,
        scope,
        resolveSellerSubject: sellerSubject,
      }),
    ).toEqual({
      status: "processed",
      sellers: [
        { sellerId: "a", status: "observed", transferId: "tr_123", amountReversed: 0 },
        { sellerId: "b", status: "ineligible" },
      ],
    });
    expect(
      await reconcileStripeSellerMovement({
        movementId: claim.movementId,
        scope,
        secretKey: "sk_test_fixture",
      }),
    ).toEqual({ status: "observed", transferId: "tr_123", amountReversed: 0 });
    reversedAmount = 400;
    expect(
      await reconcileStripeSellerMovement({
        movementId: claim.movementId,
        scope,
        secretKey: "sk_test_fixture",
      }),
    ).toEqual({ status: "observed", transferId: "tr_123", amountReversed: 400 });
    expect(
      await getAs(context, { collection: "marketplace_seller_movement", id: claim.movementId }),
    ).toMatchObject({
      doc: { movement: { observedReversedAmount: 400, reversalObservedAt: expect.any(Number) } },
    });
    const [sellerOrder] = marketplaceSellerOrderOps({
      authorize: async ({ sellerId }) => sellerId === "a",
    });
    const sellerContext: CmsOpContext = {
      actor: "api",
      request: new Request(origin),
      access: publicContext(),
      session: {
        isAuthenticated: true,
        isAdmin: false,
        role: "seller",
        user: { id: "seller-a" },
        permissions: [],
      },
    };
    const sellerView = await sellerOrder.run({ orderId: checkoutId, sellerId: "a" }, sellerContext);
    expect(sellerView).toMatchObject({
      transfer: {
        status: "transfer_observed",
        amountReversed: 400,
        observedAt: expect.any(Number),
      },
    });
    expect(JSON.stringify(sellerView)).not.toContain("tr_123");
    expect(JSON.stringify(sellerView)).not.toContain("acct_sellera");
    reversedAmount = 0;
    expect(
      await reconcileStripeSellerMovement({
        movementId: claim.movementId,
        scope,
        secretKey: "sk_test_fixture",
      }),
    ).toEqual({ status: "unavailable" });
    expect(
      await getAs(context, { collection: "marketplace_seller_movement", id: claim.movementId }),
    ).toMatchObject({ doc: { movement: { observedReversedAmount: 400 } } });
    reversedAmount = 400;
    const refunded = await getAs(context, { collection: "order", id: checkoutId });
    if (!refunded) {
      throw new Error("order missing");
    }
    await commitDocument(
      "order",
      checkoutId,
      { ...refunded.doc, paymentStatus: "refunded" },
      { ctx: context },
    );
    expect(
      await recoverStripeMarketplaceOrders({
        scope,
        resolveSellerSubject: sellerSubject,
        limit: 10,
      }),
    ).toMatchObject({
      items: [
        {
          orderId: checkoutId,
          status: "processed",
          sellers: [
            { sellerId: "a", status: "observed", transferId: "tr_123", amountReversed: 400 },
            { sellerId: "b", status: "ineligible" },
          ],
        },
      ],
    });
    expect(await dispatchClaimedStripeSellerMovement(args)).toEqual({
      status: "needs_reconciliation",
    });
    expect(posts).toBe(1);
  },
);

it("processes both frozen sellers of a paid order through the server scheduler", async () => {
  const { checkoutId } = await paidMarketplace();
  for (const [sellerId, lineId] of [
    ["a", "sand"],
    ["b", "slate"],
  ] as const) {
    await recordMarketplaceFulfillment({
      orderId: checkoutId,
      sellerId,
      actor: "staff",
      expectedRevision: 0,
      evidenceRevision: "v1",
      units: [{ lineId, quantity: 1 }],
    });
  }
  const attempt = await getAs(context, { collection: "checkout_attempt", id: checkoutId });
  if (!attempt) {
    throw new Error("attempt missing");
  }
  const route = readStripeMarketplaceRouting(attempt.doc, checkoutId, scope);
  const order = await getAs(context, { collection: "order", id: checkoutId });
  const paymentIntentId = z.string().parse(order?.doc.stripePaymentIntentId);
  const posts: Array<{ destination: string | null; amount: string | null; key: string | null }> =
    [];
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_fixture");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (value: string | Request | URL, init?: RequestInit) => {
      const url = new URL(
        typeof value === "string" ? value : "url" in value ? value.url : value.href,
      );
      if (url.pathname === "/v1/account") {
        return Response.json({ id: "acct_platform", object: "account" });
      }
      if (url.pathname.startsWith("/v1/payment_intents/")) {
        return Response.json({
          id: paymentIntentId,
          object: "payment_intent",
          livemode: false,
          status: "succeeded",
          amount_received: 4600,
          currency: "usd",
          transfer_group: route.transferGroup,
          latest_charge: "ch_123",
        });
      }
      if (url.pathname.startsWith("/v2/core/accounts/")) {
        return Response.json({
          id: url.pathname.split("/").at(-1),
          object: "v2.core.account",
          livemode: false,
          closed: false,
          applied_configurations: ["recipient"],
          identity: { country: "US" },
          defaults: { currency: "usd" },
          configuration: {
            recipient: {
              applied: true,
              capabilities: { stripe_balance: { stripe_transfers: { status: "active" } } },
            },
          },
        });
      }
      if (url.pathname === "/v1/charges/ch_123") {
        return Response.json({
          id: "ch_123",
          object: "charge",
          livemode: false,
          paid: true,
          captured: true,
          amount_captured: 4600,
          amount_refunded: 0,
          currency: "usd",
          payment_intent: paymentIntentId,
        });
      }
      if (url.pathname === "/v1/transfers" && init?.method === "POST") {
        const body = new URLSearchParams(String(init.body));
        posts.push({
          destination: body.get("destination"),
          amount: body.get("amount"),
          key: new Headers(init.headers).get("idempotency-key"),
        });
        return Response.json({
          id: `tr_${posts.length}`,
          object: "transfer",
          livemode: false,
          amount: 1610,
          amount_reversed: 0,
          reversed: false,
          currency: "usd",
          destination: body.get("destination"),
          source_transaction: "ch_123",
          transfer_group: route.transferGroup,
          metadata: { tancommerceMovementId: body.get("metadata[tancommerceMovementId]") },
        });
      }
      return new Response(null, { status: 404 });
    }),
  );
  expect(
    await recoverStripeMarketplaceOrders({
      scope: { ...scope, marketplace: "other" },
      resolveSellerSubject: sellerSubject,
    }),
  ).toEqual({ items: [], nextCursor: null });
  expect(posts).toHaveLength(0);
  expect(
    await recoverStripeMarketplaceOrders({ scope, resolveSellerSubject: sellerSubject }),
  ).toEqual({
    items: [
      {
        orderId: checkoutId,
        status: "processed",
        sellers: [
          { sellerId: "a", status: "submitted", transferId: "tr_1" },
          { sellerId: "b", status: "submitted", transferId: "tr_2" },
        ],
      },
    ],
    nextCursor: null,
  });
  expect(posts).toEqual([
    { destination: "acct_sellera", amount: "1610", key: expect.stringMatching(/^movement-/) },
    { destination: "acct_sellerb", amount: "1610", key: expect.stringMatching(/^movement-/) },
  ]);
  expect(posts[0]?.key).not.toBe(posts[1]?.key);
});

it("reports malformed marketplace routing to the recovery scheduler instead of silently skipping it", async () => {
  const { checkoutId } = await paidMarketplace();
  const attempt = await getAs(context, { collection: "checkout_attempt", id: checkoutId });
  if (!attempt) {
    throw new Error("missing attempt");
  }
  await commitDocument(
    "checkout_attempt",
    checkoutId,
    { ...attempt.doc, marketplaceRouting: {} },
    { ctx: context },
  );
  await expect(
    recoverStripeMarketplaceOrders({ scope, resolveSellerSubject: sellerSubject }),
  ).rejects.toThrow("recovery");
});

it("blocks transfer dispatch when fulfillment is revoked before dispatch", async () => {
  const { checkoutId } = await paidMarketplace();
  await recordMarketplaceFulfillment({
    orderId: checkoutId,
    sellerId: "a",
    actor: "staff",
    expectedRevision: 0,
    evidenceRevision: "v1",
    units: [{ lineId: "sand", quantity: 1 }],
  });
  const claim = await claimStripeSellerMovement({
    orderId: checkoutId,
    sellerId: "a",
    scope,
    resolveSellerSubject: sellerSubject,
  });
  if (claim.status !== "claimed") {
    throw new Error("claim failed");
  }
  const recovered = await recoverStripeSellerMovementClaim({ movementId: claim.movementId, scope });
  expect(recovered.status).toBe("recovered");
  if (recovered.status !== "recovered") {
    throw new Error("recovery failed");
  }
  expect(
    await dispatchClaimedStripeSellerMovement({
      movementId: claim.movementId,
      token: claim.token,
      secretKey: "sk_test_fixture",
      resolveSellerSubject: sellerSubject,
    }),
  ).toEqual({ status: "ineligible" });
  expect(
    await revokeMarketplaceFulfillment({
      orderId: checkoutId,
      sellerId: "a",
      actor: "staff",
      expectedRevision: 1,
    }),
  ).toMatchObject({ reconciliationRequired: true });
  const rows = (await listAs(context, { collection: "marketplace_seller_movement" })).items;
  const movement = z
    .object({ transferGroup: z.string(), paymentIntentId: z.string(), paymentAmount: z.number() })
    .parse(rows[0]?.doc.movement);
  const fetcher = vi.fn(async (value: string | Request | URL) => {
    const url = new URL(
      typeof value === "string" ? value : "url" in value ? value.url : value.href,
    );
    if (url.pathname === "/v1/account") {
      return Response.json({ id: "acct_platform", object: "account" });
    }
    if (url.pathname.startsWith("/v1/payment_intents/")) {
      return Response.json({
        id: movement.paymentIntentId,
        object: "payment_intent",
        livemode: false,
        status: "succeeded",
        amount_received: movement.paymentAmount,
        currency: "usd",
        transfer_group: movement.transferGroup,
        latest_charge: "ch_123",
      });
    }
    throw new Error("unexpected request");
  });
  vi.stubGlobal("fetch", fetcher);
  expect(
    await dispatchClaimedStripeSellerMovement({
      movementId: claim.movementId,
      token: recovered.token,
      secretKey: "sk_test_fixture",
      resolveSellerSubject: sellerSubject,
    }),
  ).toEqual({ status: "needs_reconciliation" });
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it("recovers a provider preflight rejection that definitively sent no transfer", async () => {
  const { checkoutId } = await paidMarketplace();
  await recordMarketplaceFulfillment({
    orderId: checkoutId,
    sellerId: "a",
    actor: "staff",
    expectedRevision: 0,
    evidenceRevision: "v1",
    units: [{ lineId: "sand", quantity: 1 }],
  });
  const claim = await claimStripeSellerMovement({
    orderId: checkoutId,
    sellerId: "a",
    scope,
    resolveSellerSubject: sellerSubject,
  });
  if (claim.status !== "claimed") {
    throw new Error("claim failed");
  }
  const rows = (await listAs(context, { collection: "marketplace_seller_movement" })).items;
  const movement = z
    .object({ transferGroup: z.string(), paymentIntentId: z.string(), paymentAmount: z.number() })
    .parse(rows[0]?.doc.movement);
  let posts = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (value: string | Request | URL, init?: RequestInit) => {
      const url = new URL(
        typeof value === "string" ? value : "url" in value ? value.url : value.href,
      );
      if (init?.method === "POST") {
        posts++;
      }
      if (url.pathname === "/v1/account") {
        return Response.json({ id: "acct_platform", object: "account" });
      }
      if (url.pathname.startsWith("/v1/payment_intents/")) {
        return Response.json({
          id: movement.paymentIntentId,
          object: "payment_intent",
          livemode: false,
          status: "succeeded",
          amount_received: movement.paymentAmount,
          currency: "usd",
          transfer_group: movement.transferGroup,
          latest_charge: "ch_123",
        });
      }
      if (url.pathname.startsWith("/v2/core/accounts/")) {
        return Response.json({
          id: "acct_sellera",
          object: "v2.core.account",
          livemode: false,
          closed: false,
          applied_configurations: ["recipient"],
          identity: { country: "US" },
          defaults: { currency: "usd" },
          configuration: {
            recipient: {
              applied: true,
              capabilities: { stripe_balance: { stripe_transfers: { status: "restricted" } } },
            },
          },
        });
      }
      return new Response(null, { status: 404 });
    }),
  );
  const args = {
    movementId: claim.movementId,
    token: claim.token,
    secretKey: "sk_test_fixture",
    resolveSellerSubject: sellerSubject,
  };
  expect(await dispatchClaimedStripeSellerMovement(args)).toEqual({ status: "not_started" });
  const recovered = await recoverStripeSellerMovementClaim({ movementId: claim.movementId, scope });
  expect(recovered.status).toBe("recovered");
  if (recovered.status !== "recovered") {
    throw new Error("recovery failed");
  }
  expect(await dispatchClaimedStripeSellerMovement(args)).toEqual({ status: "ineligible" });
  expect(await dispatchClaimedStripeSellerMovement({ ...args, token: recovered.token })).toEqual({
    status: "not_started",
  });
  expect(posts).toBe(0);
});

it("atomically claims one fulfilled seller movement bound to the paid order and destination", async () => {
  const { checkoutId, stripe } = await paidMarketplace();
  await recordMarketplaceFulfillment({
    orderId: checkoutId,
    sellerId: "a",
    actor: "staff",
    expectedRevision: 0,
    evidenceRevision: "fulfillment-v1",
    units: [{ lineId: "sand", quantity: 1 }],
  });
  const before = stripe.fetchStripe.mock.calls.length;
  const args = { orderId: checkoutId, sellerId: "a", scope, resolveSellerSubject: sellerSubject };
  const claim = await claimStripeSellerMovement(args);
  expect(claim).toMatchObject({
    status: "claimed",
    movementId: expect.stringMatching(/^movement-[a-f0-9]{64}$/),
    token: expect.stringMatching(/^[a-f0-9]{64}$/),
  });
  expect(await claimStripeSellerMovement(args)).toEqual({ status: "needs_reconciliation" });
  expect(await claimStripeSellerMovement({ ...args, sellerId: "b" })).toEqual({
    status: "ineligible",
  });
  expect(stripe.fetchStripe.mock.calls).toHaveLength(before);
  const rows = (await listAs(context, { collection: "marketplace_seller_movement" })).items;
  expect(rows).toHaveLength(1);
  expect(rows[0]?.doc.movement).toMatchObject({
    orderId: checkoutId,
    sellerId: "a",
    amount: 1610,
    recipientId: "acct_sellera",
    currency: "USD",
    state: "claimed",
  });
  if (claim.status !== "claimed") {
    throw new Error("missing claim");
  }
  expect(JSON.stringify(rows)).not.toContain(claim.token);
  expect(
    await (
      await op("get", {
        token: owner,
        input: { collection: "marketplace_seller_movement", id: rows[0]?.id },
      })
    ).json(),
  ).toEqual({ result: null });
}, 20_000);

it("refuses seller scope substitution and a seller with a reserved refund before claiming", async () => {
  const { checkoutId } = await paidMarketplace();
  await recordMarketplaceFulfillment({
    orderId: checkoutId,
    sellerId: "a",
    actor: "staff",
    expectedRevision: 0,
    evidenceRevision: "fulfillment-v1",
    units: [{ lineId: "sand", quantity: 1 }],
  });
  const args = { orderId: checkoutId, sellerId: "a", scope, resolveSellerSubject: sellerSubject };
  expect(
    await claimStripeSellerMovement({ ...args, scope: { ...scope, marketplace: "other" } }),
  ).toEqual({ status: "ineligible" });
  expect(
    await claimStripeSellerMovement({ ...args, resolveSellerSubject: async () => "other-user" }),
  ).toEqual({ status: "ineligible" });
  await reserveMarketplaceRefund({
    orderId: checkoutId,
    requestId: randomUUID(),
    actor: "staff",
    exposureAcknowledged: true,
    selection: { kind: "partial", lines: [{ lineId: "sand", quantity: 1 }], shipping: 0, tax: 0 },
  });
  expect(await claimStripeSellerMovement(args)).toEqual({ status: "ineligible" });
  expect((await listAs(context, { collection: "marketplace_seller_movement" })).items).toHaveLength(
    0,
  );
}, 20_000);

it("creates distinct conserved movement claims for both fulfilled sellers", async () => {
  const { checkoutId } = await paidMarketplace();
  for (const item of [
    { sellerId: "a", lineId: "sand" },
    { sellerId: "b", lineId: "slate" },
  ]) {
    await recordMarketplaceFulfillment({
      orderId: checkoutId,
      sellerId: item.sellerId,
      actor: "staff",
      expectedRevision: 0,
      evidenceRevision: `fulfilled-${item.sellerId}`,
      units: [{ lineId: item.lineId, quantity: 1 }],
    });
  }
  const first = await claimStripeSellerMovement({
    orderId: checkoutId,
    sellerId: "a",
    scope,
    resolveSellerSubject: sellerSubject,
  });
  const second = await claimStripeSellerMovement({
    orderId: checkoutId,
    sellerId: "b",
    scope,
    resolveSellerSubject: sellerSubject,
  });
  expect(first.status).toBe("claimed");
  expect(second.status).toBe("claimed");
  if (first.status !== "claimed" || second.status !== "claimed") {
    throw new Error("missing claims");
  }
  expect(first.movementId).not.toBe(second.movementId);
  const rows = (await listAs(context, { collection: "marketplace_seller_movement" })).items;
  const amounts = rows.map((row) => z.object({ amount: z.int() }).parse(row.doc.movement).amount);
  expect(amounts.sort((a, b) => a - b)).toEqual([1610, 1610]);
  expect(amounts.reduce((sum, amount) => sum + amount, 0)).toBe(3220);
}, 20_000);

it("honors fulfillment revocation on either side of a durable movement claim", async () => {
  const { checkoutId } = await paidMarketplace();
  const args = { orderId: checkoutId, scope, resolveSellerSubject: sellerSubject };
  await recordMarketplaceFulfillment({
    orderId: checkoutId,
    sellerId: "a",
    actor: "staff",
    expectedRevision: 0,
    evidenceRevision: "fulfillment-a",
    units: [{ lineId: "sand", quantity: 1 }],
  });
  await revokeMarketplaceFulfillment({
    orderId: checkoutId,
    sellerId: "a",
    actor: "staff",
    expectedRevision: 1,
  });
  expect(await claimStripeSellerMovement({ ...args, sellerId: "a" })).toEqual({
    status: "ineligible",
  });
  await recordMarketplaceFulfillment({
    orderId: checkoutId,
    sellerId: "b",
    actor: "staff",
    expectedRevision: 0,
    evidenceRevision: "fulfillment-b",
    units: [{ lineId: "slate", quantity: 1 }],
  });
  expect(await claimStripeSellerMovement({ ...args, sellerId: "b" })).toMatchObject({
    status: "claimed",
  });
  expect(
    await revokeMarketplaceFulfillment({
      orderId: checkoutId,
      sellerId: "b",
      actor: "staff",
      expectedRevision: 1,
    }),
  ).toMatchObject({ reconciliationRequired: true });
  expect(await claimStripeSellerMovement({ ...args, sellerId: "b" })).toEqual({
    status: "needs_reconciliation",
  });
}, 20_000);

it("refuses a changed paid checkout identity or stale seller eligibility", async () => {
  const { checkoutId } = await paidMarketplace();
  await recordMarketplaceFulfillment({
    orderId: checkoutId,
    sellerId: "a",
    actor: "staff",
    expectedRevision: 0,
    evidenceRevision: "fulfillment-v1",
    units: [{ lineId: "sand", quantity: 1 }],
  });
  const args = { orderId: checkoutId, sellerId: "a", scope, resolveSellerSubject: sellerSubject };
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 300_001);
  try {
    expect(await claimStripeSellerMovement(args)).toEqual({ status: "ineligible" });
  } finally {
    clock.mockRestore();
  }
  const attempt = await getAs(context, { collection: "checkout_attempt", id: checkoutId });
  if (!attempt) {
    throw new Error("missing attempt");
  }
  await commitDocument(
    "checkout_attempt",
    checkoutId,
    { ...attempt.doc, providerSessionKey: "substituted" },
    { ctx: context },
  );
  expect(await claimStripeSellerMovement(args)).toEqual({ status: "ineligible" });
  expect((await listAs(context, { collection: "marketplace_seller_movement" })).items).toHaveLength(
    0,
  );
}, 20_000);

it("selects only fresh, seller-bound destinations for the frozen marketplace allocation", async () => {
  const checkoutId = await setup();
  const resolver = vi.fn(async () => sellerSubjects);
  const result = await prepareStripeMarketplaceDestinations({
    checkoutId,
    scope,
    resolveSellerSubjects: resolver,
  });
  expect(result).toMatchObject({
    status: "ready",
    marketplaceId: "market-a",
    currency: "USD",
    sellers: [
      { sellerId: "a", recipientId: "acct_sellera", amount: 1610 },
      { sellerId: "b", recipientId: "acct_sellerb", amount: 1610 },
    ],
  });
  expect(resolver).toHaveBeenCalledOnce();
}, 20_000);

it("rejects another marketplace, account, environment, seller subject, or missing seller", async () => {
  const checkoutId = await setup();
  for (const value of [
    { scope: { ...scope, marketplace: "market-b" }, subjects: sellerSubjects },
    { scope: { ...scope, account: "acct_other" }, subjects: sellerSubjects },
    { scope: { ...scope, environment: "live" as const }, subjects: sellerSubjects },
    {
      scope,
      subjects: [{ ...sellerSubjects[0], sellerSubject: "other-user" }, sellerSubjects[1]],
    },
    { scope, subjects: [sellerSubjects[0]] },
    { scope, subjects: [sellerSubjects[0], sellerSubjects[0]] },
  ]) {
    expect(
      await prepareStripeMarketplaceDestinations({
        checkoutId,
        scope: value.scope,
        resolveSellerSubjects: async () => value.subjects,
      }),
    ).toEqual({ status: "unavailable" });
  }
}, 20_000);

it("fails closed for stale capability and inconsistent association indexes", async () => {
  const checkoutId = await setup();
  const args = { checkoutId, scope, resolveSellerSubjects: async () => sellerSubjects };
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 300_001);
  try {
    expect(await prepareStripeMarketplaceDestinations(args)).toEqual({ status: "unavailable" });
  } finally {
    clock.mockRestore();
  }
  const rows = (await listAs(context, { collection: "marketplace_seller_account" })).items;
  const index = rows.find((row) => row.id.startsWith("account-"));
  if (!index) {
    throw new Error("missing account index");
  }
  await commitDocument(
    "marketplace_seller_account",
    index.id,
    { ...index.doc, association: {} },
    { ctx: context },
  );
  expect(await prepareStripeMarketplaceDestinations(args)).toEqual({ status: "unavailable" });
}, 20_000);

it("rejects a checkout whose saved quote no longer matches its frozen allocation", async () => {
  const checkoutId = await setup();
  const attempt = await getAs(context, { collection: "checkout_attempt", id: checkoutId });
  if (!attempt) {
    throw new Error("missing attempt");
  }
  const quote = z
    .looseObject({ items: z.array(z.looseObject({ unitAmount: z.number() })) })
    .parse(attempt.doc.quote);
  const first = quote.items[0];
  if (!first) {
    throw new Error("missing quote line");
  }
  first.unitAmount += 1;
  await commitDocument("checkout_attempt", checkoutId, { ...attempt.doc, quote }, { ctx: context });
  const resolver = vi.fn(async () => sellerSubjects);
  expect(
    await prepareStripeMarketplaceDestinations({
      checkoutId,
      scope,
      resolveSellerSubjects: resolver,
    }),
  ).toEqual({ status: "unavailable" });
  expect(resolver).not.toHaveBeenCalled();
}, 20_000);

it("persists one immutable destination binding alongside the private checkout", async () => {
  const checkoutId = await setup();
  const args = { checkoutId, scope, resolveSellerSubjects: async () => sellerSubjects };
  expect(await bindStripeMarketplaceDestinations(args)).toEqual({
    status: "bound",
    duplicate: false,
  });
  const first = await getAs(context, { collection: "checkout_attempt", id: checkoutId });
  expect(first?.doc.marketplaceRouting).toMatchObject({
    provider: "stripe",
    scope,
    currency: "USD",
    sellers: [
      { sellerId: "a", recipientId: "acct_sellera", amount: 1610 },
      { sellerId: "b", recipientId: "acct_sellerb", amount: 1610 },
    ],
  });
  if (!first) {
    throw new Error("missing attempt");
  }
  expect(readStripeMarketplaceRouting(first.doc, checkoutId, scope)).toMatchObject({
    marketplaceId: "market-a",
    currency: "USD",
    transferGroup: expect.stringMatching(/^order-[a-f0-9]{64}$/),
    sellers: [
      { sellerId: "a", recipientId: "acct_sellera", amount: 1610 },
      { sellerId: "b", recipientId: "acct_sellerb", amount: 1610 },
    ],
  });
  expect(() =>
    readStripeMarketplaceRouting(first.doc, checkoutId, { ...scope, account: "acct_other" }),
  ).toThrow();
  expect(await bindStripeMarketplaceDestinations(args)).toEqual({
    status: "bound",
    duplicate: true,
  });
  expect(
    (
      await refreshStripeSellerCapability({
        scope,
        providerId: "stripe",
        ...sellerSubjects[0],
        currency: "USD",
        secretKey: "sk_test_fixture",
      })
    ).status,
  ).toBe("capability_active");
  expect(await bindStripeMarketplaceDestinations(args)).toEqual({
    status: "bound",
    duplicate: true,
  });
  const second = await getAs(context, { collection: "checkout_attempt", id: checkoutId });
  expect(second?.doc._revision).toBe(first?.doc._revision);
  expect(JSON.stringify(second?.doc.marketplaceRouting)).not.toContain("user-a");
  for (const token of [undefined, owner, staff]) {
    expect(
      await (
        await op("get", { token, input: { collection: "checkout_attempt", id: checkoutId } })
      ).json(),
    ).toEqual({ result: null });
  }
}, 20_000);

it("does not replace an inconsistent binding or attach one after provider initiation", async () => {
  const checkoutId = await setup();
  const args = { checkoutId, scope, resolveSellerSubjects: async () => sellerSubjects };
  expect(await bindStripeMarketplaceDestinations(args)).toMatchObject({ status: "bound" });
  const first = await getAs(context, { collection: "checkout_attempt", id: checkoutId });
  if (!first) {
    throw new Error("missing attempt");
  }
  const binding = z
    .looseObject({ sellers: z.array(z.looseObject({ recipientId: z.string() })) })
    .parse(first.doc.marketplaceRouting);
  const seller = binding.sellers[0];
  if (!seller) {
    throw new Error("missing seller");
  }
  seller.recipientId = "acct_substituted";
  await commitDocument(
    "checkout_attempt",
    checkoutId,
    { ...first.doc, marketplaceRouting: binding },
    { ctx: context },
  );
  expect(await bindStripeMarketplaceDestinations(args)).toEqual({ status: "unavailable" });
  const next = await getAs(context, { collection: "checkout_attempt", id: checkoutId });
  if (!next) {
    throw new Error("missing attempt");
  }
  expect(() => readStripeMarketplaceRouting(next.doc, checkoutId, scope)).toThrow();
  expect(next?.doc.marketplaceRouting).toMatchObject({
    sellers: expect.arrayContaining([expect.objectContaining({ recipientId: "acct_substituted" })]),
  });
}, 20_000);

it("refuses to add a new binding after a provider request has started", async () => {
  const checkoutId = await setup();
  const attempt = await getAs(context, { collection: "checkout_attempt", id: checkoutId });
  if (!attempt) {
    throw new Error("missing attempt");
  }
  await commitDocument(
    "checkout_attempt",
    checkoutId,
    { ...attempt.doc, stripeAccountId: "acct_platform" },
    { ctx: context },
  );
  expect(
    await bindStripeMarketplaceDestinations({
      checkoutId,
      scope,
      resolveSellerSubjects: async () => sellerSubjects,
    }),
  ).toEqual({ status: "unavailable" });
}, 20_000);

it("creates one platform checkout and settles the verified two-seller allocation", async () => {
  const checkoutId = await setup();
  const args = { checkoutId, scope, resolveSellerSubjects: async () => sellerSubjects };
  expect(await bindStripeMarketplaceDestinations(args)).toMatchObject({ status: "bound" });
  const stripe = stripeFixture();
  stripe.settings.account = "acct_platform";
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", webhookSecret);
  const started = await startStripeMarketplaceCheckout(
    "tancommerce",
    "shopper:first",
    checkoutId,
    { successUrl: origin + "/success", cancelUrl: origin + "/cancel" },
    args,
    "buyer@example.com",
  );
  expect(started).toMatchObject({
    checkoutId,
    url: expect.stringContaining("checkout.stripe.com"),
  });
  expect(stripe.creates).toHaveLength(1);
  expect(stripe.creates[0]?.form.get("payment_intent_data[transfer_group]")).toMatch(
    /^order-[a-f0-9]{64}$/,
  );
  const session = [...stripe.created.values()][0];
  if (!session) {
    throw new Error("missing Stripe session");
  }
  stripe.capture(session);
  expect((await webhook(checkoutEvent("evt_marketplace", session))).status).toBe(204);
  const order = await getAs(context, { collection: "order", id: checkoutId });
  expect(order?.doc).toMatchObject({ amount: 4600, currency: "USD", paymentStatus: "paid" });
  expect((await getAs(context, { collection: "product_variant", id: "sand" }))?.doc.inventory).toBe(
    3,
  );
}, 20_000);

it("denies another owner and a different Stripe platform before creating a session", async () => {
  const checkoutId = await setup();
  const args = { checkoutId, scope, resolveSellerSubjects: async () => sellerSubjects };
  expect(await bindStripeMarketplaceDestinations(args)).toMatchObject({ status: "bound" });
  const stripe = stripeFixture();
  const options = { successUrl: origin + "/success", cancelUrl: origin + "/cancel" };
  await expect(
    startStripeMarketplaceCheckout("tancommerce", "shopper:other", checkoutId, options, args),
  ).rejects.toThrow();
  stripe.settings.account = "acct_other";
  await expect(
    startStripeMarketplaceCheckout("tancommerce", "shopper:first", checkoutId, options, args),
  ).rejects.toThrow();
  expect(stripe.creates).toHaveLength(0);
}, 20_000);

it("freezes marketplace scope before awaiting the host identity resolver", async () => {
  const checkoutId = await setup();
  const mutable = {
    checkoutId,
    scope: { ...scope, account: String(scope.account) },
    resolveSellerSubjects: async () => {
      mutable.scope.account = "acct_other";
      return sellerSubjects;
    },
  };
  const stripe = stripeFixture();
  stripe.settings.account = "acct_platform";
  expect(
    await startStripeMarketplaceCheckout(
      "tancommerce",
      "shopper:first",
      checkoutId,
      { successUrl: origin + "/success", cancelUrl: origin + "/cancel" },
      mutable,
    ),
  ).toMatchObject({ checkoutId });
  expect(stripe.creates).toHaveLength(1);
}, 20_000);

it("does not settle when the captured PaymentIntent has a different transfer group", async () => {
  const checkoutId = await setup();
  const args = { checkoutId, scope, resolveSellerSubjects: async () => sellerSubjects };
  expect(await bindStripeMarketplaceDestinations(args)).toMatchObject({ status: "bound" });
  const stripe = stripeFixture();
  stripe.settings.account = "acct_platform";
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", webhookSecret);
  await startStripeMarketplaceCheckout(
    "tancommerce",
    "shopper:first",
    checkoutId,
    { successUrl: origin + "/success", cancelUrl: origin + "/cancel" },
    args,
  );
  const session = [...stripe.created.values()][0];
  if (!session) {
    throw new Error("missing session");
  }
  stripe.capture(session, { transfer_group: `order-${"f".repeat(64)}` });
  await webhook(checkoutEvent("evt_wronggroup", session));
  expect(await getAs(context, { collection: "order", id: checkoutId })).toBeNull();
  expect((await getAs(context, { collection: "product_variant", id: "sand" }))?.doc.inventory).toBe(
    4,
  );
}, 20_000);

it("retries a marketplace payment when the transfer group is temporarily unavailable", async () => {
  const checkoutId = await setup();
  const args = { checkoutId, scope, resolveSellerSubjects: async () => sellerSubjects };
  expect(await bindStripeMarketplaceDestinations(args)).toMatchObject({ status: "bound" });
  const stripe = stripeFixture();
  stripe.settings.account = "acct_platform";
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", webhookSecret);
  await startStripeMarketplaceCheckout(
    "tancommerce",
    "shopper:first",
    checkoutId,
    { successUrl: origin + "/success", cancelUrl: origin + "/cancel" },
    args,
  );
  const session = [...stripe.created.values()][0];
  if (!session) {
    throw new Error("missing session");
  }
  stripe.capture(session, { transfer_group: null });
  const event = checkoutEvent("evt_groupawait", session);
  expect((await webhook(event)).status).toBe(503);
  expect(await getAs(context, { collection: "order", id: checkoutId })).toBeNull();
  stripe.capture(session);
  expect((await webhook(event)).status).toBe(204);
  expect((await getAs(context, { collection: "order", id: checkoutId }))?.doc.paymentStatus).toBe(
    "paid",
  );
}, 20_000);

it.skipIf(!process.env.TANCOMMERCE_TEST_POSTGRES_URL)(
  "serializes simultaneous bindings across PostgreSQL connections",
  async () => {
    const checkoutId = await setup();
    const storage = await getStorage();
    const transaction = storage.transaction.bind(storage);
    const transactions = new Set<StorageOps>();
    let release: (() => void) | undefined;
    const both = new Promise<void>((resolve) => {
      release = resolve;
    });
    storage.transaction = (run) =>
      transaction(async (tx) => {
        if (transactions.size < 2) {
          transactions.add(tx);
          if (transactions.size === 2) {
            release?.();
          }
          await both;
        }
        return run(tx);
      });
    try {
      const args = { checkoutId, scope, resolveSellerSubjects: async () => sellerSubjects };
      const results = await Promise.all([
        bindStripeMarketplaceDestinations(args),
        bindStripeMarketplaceDestinations(args),
      ]);
      expect(transactions.size).toBe(2);
      expect(
        results.filter((result) => result.status === "bound" && !result.duplicate),
      ).toHaveLength(1);
      expect(
        results.filter((result) => result.status === "bound" && result.duplicate),
      ).toHaveLength(1);
    } finally {
      storage.transaction = transaction;
    }
  },
  30_000,
);

it.skipIf(!process.env.TANCOMMERCE_TEST_POSTGRES_URL)(
  "claims one seller movement across overlapping PostgreSQL transactions",
  async () => {
    const { checkoutId } = await paidMarketplace();
    await recordMarketplaceFulfillment({
      orderId: checkoutId,
      sellerId: "a",
      actor: "staff",
      expectedRevision: 0,
      evidenceRevision: "fulfillment-v1",
      units: [{ lineId: "sand", quantity: 1 }],
    });
    const storage = await getStorage();
    const transaction = storage.transaction.bind(storage);
    const transactions = new Set<StorageOps>();
    let release: (() => void) | undefined;
    const both = new Promise<void>((resolve) => {
      release = resolve;
    });
    storage.transaction = (run) =>
      transaction(async (tx) => {
        if (transactions.size < 2) {
          transactions.add(tx);
          if (transactions.size === 2) {
            release?.();
          }
          await both;
        }
        return run(tx);
      });
    try {
      const args = {
        orderId: checkoutId,
        sellerId: "a",
        scope,
        resolveSellerSubject: sellerSubject,
      };
      const results = await Promise.all([
        claimStripeSellerMovement(args),
        claimStripeSellerMovement(args),
      ]);
      expect(transactions.size).toBe(2);
      expect(results.filter((result) => result.status === "claimed")).toHaveLength(1);
      expect(results.filter((result) => result.status === "needs_reconciliation")).toHaveLength(1);
    } finally {
      storage.transaction = transaction;
    }
  },
  30_000,
);

it("observes a dispute on the verified Connect platform payment and alerts only marketplace staff", async () => {
  const { checkoutId, stripe } = await paidMarketplace();
  const session = [...stripe.created.values()][0];
  if (!session) {
    throw new Error("The marketplace Checkout Session is missing.");
  }
  const disputeId = "du_marketplace";
  let disputeStatus = "lost";
  const send = vi.fn(async () => ({}));
  setMailAdapter({ send });
  marketplaceDisputeRecipients.mockReturnValue(["marketplace@example.test"]);
  const fallback = stripe.fetchStripe.getMockImplementation();
  stripe.fetchStripe.mockImplementation(async (input, init) => {
    const url = new URL(new Request(input, init).url);
    if (url.pathname === `/v1/disputes/${disputeId}`) {
      return Response.json({
        object: "dispute",
        id: disputeId,
        payment_intent: "pi_" + session.id,
        livemode: false,
        amount: 4600,
        currency: "usd",
        status: disputeStatus,
        evidence_details: { due_by: 0 },
      });
    }
    if (!fallback) {
      throw new Error("Stripe fixture is missing.");
    }
    return fallback(input, init);
  });
  const event = (account?: string, id = "evt_marketdispute") =>
    JSON.stringify({
      id,
      type: "charge.dispute.closed",
      created: 1_800_000_000,
      livemode: false,
      account,
      data: { object: { object: "dispute", id: disputeId } },
    });
  expect((await webhook(event("acct_seller"))).status).toBe(204);
  stripe.settings.account = "acct_other";
  expect((await webhook(event())).status).toBe(204);
  stripe.settings.account = "acct_platform";
  stripe.capture(session, { transfer_group: "order_foreign" });
  expect((await webhook(event())).status).toBe(204);
  const storage = await getStorage();
  const observations = () => storage.queryDocuments({ collections: ["stripe_order_dispute"] });
  expect((await observations()).items).toHaveLength(0);

  stripe.capture(session);
  expect((await webhook(event())).status).toBe(204);
  expect((await webhook(event())).status).toBe(204);
  await runEventDispatch();
  expect(disputeRecipients).not.toHaveBeenCalled();
  expect(marketplaceDisputeRecipients).toHaveBeenCalledExactlyOnceWith({
    storeId: "tancommerce",
    marketplaceId: "market-a",
    stripeAccountId: "acct_platform",
    livemode: false,
    orderId: checkoutId,
  });
  expect(send).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      to: "marketplace@example.test",
      subject: expect.stringContaining("marketplace order"),
      text: expect.stringContaining("Review any seller transfers separately."),
    }),
  );
  const { items } = await observations();
  expect(items).toHaveLength(1);
  expect(items[0]?.doc).toMatchObject({
    orderId: checkoutId,
    marketplaceId: "market-a",
    stripeAccountId: "acct_platform",
    status: "lost",
    amount: 4600,
    published: false,
  });
  checkoutReportOrders.add(checkoutId);
  const day = new Date().toISOString().slice(0, 10);
  const readReport = async () => {
    const response = await op("tancommerceGetOrderStatusReport", {
      token: staff,
      input: { startDate: day, endDate: day },
    });
    expect(response.status).toBe(200);
    return response.json();
  };
  expect(await readReport()).toMatchObject({
    result: {
      orderMoneyByCurrency: [
        {
          currency: "USD",
          orderTotalAmount: 4600,
          recordedRefundAmount: 0,
          stripeDisputeLostAmount: 4600,
          netAfterRefundsAndDisputes: 0,
        },
      ],
    },
  });
  const refund = {
    orderId: checkoutId,
    actor: "staff",
    selection: { kind: "full" as const },
  };
  await expect(previewMarketplaceRefund(refund)).rejects.toThrow("balance after Stripe disputes");
  await expect(
    reserveMarketplaceRefund({
      ...refund,
      requestId: randomUUID(),
      exposureAcknowledged: true,
    }),
  ).rejects.toThrow("balance after Stripe disputes");
  disputeStatus = "won";
  expect((await webhook(event(undefined, "evt_marketdisputewon"))).status).toBe(204);
  expect(await readReport()).toMatchObject({
    result: {
      orderMoneyByCurrency: [
        {
          currency: "USD",
          stripeDisputeLostAmount: 0,
          netAfterRefundsAndDisputes: 4600,
        },
      ],
    },
  });
  await expect(previewMarketplaceRefund(refund)).resolves.toMatchObject({ amount: 4600 });
  expect(
    (await storage.queryDocuments({ collections: ["marketplace_seller_movement"] })).items,
  ).toHaveLength(0);
});

it("prices a seller coupon against only that seller's lines and freezes the exact allocation", async () => {
  await setItem(owner, "sand", 1);
  await setItem(owner, "slate", 1);
  await commitDocument("coupon", "seller-promo", {
    code: "SELLER-PROMO",
    discountType: "percent",
    amount: 1000,
    marketplaceSeller: { marketplaceId: "market-a", sellerId: "a" },
    published: false,
  });
  const request = new Request(origin);
  const lines = [
    { variantId: "sand", sellerId: "a" },
    { variantId: "slate", sellerId: "b" },
  ];
  let marketplaceId = "market-a";
  let finalSeller = "a";
  const marketplace: MarketplaceCheckoutConfig = {
    lockForCheckout: async () => {},
    resolveCouponOwners: async () => ({ marketplaceId, lines }),
    resolve: async () => ({
      marketplaceId: "market-a",
      policyRevision: "v1",
      defaultCommissionBps: 3000,
      feeBearer: "platform",
      routing: "fulfillment",
      lines: [{ variantId: "sand", sellerId: finalSeller }, lines[1]],
      discounts: [],
    }),
  };
  const apply = (code: string) =>
    applyCouponToCart("tancommerce", "shopper:first", code, { request, marketplace });
  await expect(applyCouponToCart("tancommerce", "shopper:first", "SELLER-PROMO")).rejects.toThrow(
    "This coupon could not be applied",
  );
  marketplaceId = "foreign-marketplace";
  await expect(apply("SELLER-PROMO")).rejects.toThrow("This coupon could not be applied");
  marketplaceId = "market-a";
  await apply("SELLER-PROMO");
  const pricing = { request, marketplace };
  const quote = await getCheckoutQuote("tancommerce", "shopper:first", pricing);
  expect(quote).toMatchObject({
    payableAmount: 4370,
    adjustments: { discount: 230 },
    coupons: [{ code: "SELLER-PROMO", discount: 230 }],
  });
  finalSeller = "b";
  await expect(
    confirmCheckout("tancommerce", "shopper:first", quote.version, randomUUID(), pricing),
  ).rejects.toThrow("Marketplace checkout is unavailable");
  finalSeller = "a";
  const attempt = await confirmCheckout(
    "tancommerce",
    "shopper:first",
    quote.version,
    randomUUID(),
    pricing,
  );
  const saved = await getAs(context, { collection: "checkout_attempt", id: attempt.id });
  expect(saved?.doc.marketplaceAllocation).toMatchObject({
    payableAmount: 4370,
    discounts: [{ amount: 230, eligibleLineIds: ["sand"], sellerFunded: true }],
    sellers: [
      { sellerId: "a", amount: 1449 },
      { sellerId: "b", amount: 1610 },
    ],
    ranges: expect.arrayContaining([
      expect.objectContaining({ lineId: "sand", sellerId: "a", paid: 2070, commission: 621 }),
      expect.objectContaining({ lineId: "slate", sellerId: "b", paid: 2300 }),
    ]),
  });
  expect(
    calculateMarketplaceRefund(
      saved?.doc.marketplaceAllocation,
      { units: [], shipping: 0, tax: 0 },
      { kind: "partial", lines: [{ lineId: "sand", quantity: 1 }], shipping: 0, tax: 0 },
    ),
  ).toMatchObject({
    amount: 2070,
    platformAdjustment: 621,
    sellers: [{ sellerId: "a", recovery: 1449, commission: 621 }],
  });

  await prepareMarketplaceSellers();
  const { stripe } = await paidMarketplace(attempt.id);
  expect(stripe.creates[0]?.form.get("line_items[0][price_data][unit_amount]")).toBe("4370");
  await recordMarketplaceFulfillment({
    orderId: attempt.id,
    sellerId: "a",
    actor: "staff",
    expectedRevision: 0,
    evidenceRevision: "v1",
    units: [{ lineId: "sand", quantity: 1 }],
  });
  expect(
    await claimStripeSellerMovement({
      orderId: attempt.id,
      sellerId: "a",
      scope,
      resolveSellerSubject: sellerSubject,
    }),
  ).toMatchObject({ status: "claimed" });
  const rows = (await listAs(context, { collection: "marketplace_seller_movement" })).items;
  expect(rows[0]?.doc.movement).toMatchObject({ sellerId: "a", amount: 1449, paymentAmount: 4370 });
});

it("waives only verified packages for the seller owning a free-shipping coupon", async () => {
  await setItem(owner, "sand", 1);
  await setItem(owner, "slate", 1);
  await commitDocument("coupon", "seller-shipping", {
    code: "SELLER-SHIPPING",
    discountType: "fixed_cart",
    amount: 0,
    freeShipping: true,
    marketplaceSeller: { marketplaceId: "market-a", sellerId: "a" },
    published: false,
  });
  expect(
    (
      await op("tancommerceSetCheckoutDestination", {
        token: owner,
        method: "POST",
        input: { destination: { country: "US" } },
      })
    ).status,
  ).toBe(200);
  const request = new Request(origin);
  const lines = [
    { variantId: "sand", sellerId: "a" },
    { variantId: "slate", sellerId: "b" },
  ];
  const marketplace: MarketplaceCheckoutConfig = {
    sellerFreeShipping: true,
    allocateSellerShipping: true,
    allocateSellerTax: true,
    lockForCheckout: async () => {},
    resolveCouponOwners: async () => ({ marketplaceId: "market-a", lines }),
    resolve: async () => ({
      marketplaceId: "market-a",
      policyRevision: "v1",
      defaultCommissionBps: 3000,
      feeBearer: "platform",
      routing: "fulfillment",
      lines,
      discounts: [],
    }),
  };
  await expect(
    applyCouponToCart("tancommerce", "shopper:first", "SELLER-SHIPPING", {
      request,
      marketplace: { ...marketplace, sellerFreeShipping: undefined },
    }),
  ).rejects.toThrow("This coupon could not be applied");
  await applyCouponToCart("tancommerce", "shopper:first", "SELLER-SHIPPING", {
    request,
    marketplace,
  });

  const packages = [
    { id: "seller-a", variantIds: ["sand"], amount: 0, undiscountedAmount: 500, taxAmount: 0 },
    { id: "seller-b", variantIds: ["slate"], amount: 700, undiscountedAmount: 700, taxAmount: 35 },
  ];
  const taxBreakdown = {
    priceBasis: "exclusive" as const,
    lines: [
      {
        variantId: "sand",
        taxClass: "",
        amount: 2300,
        netAmount: 2300,
        taxAmount: 230,
        grossAmount: 2530,
        taxes: [{ rateId: "rate-a", amount: 230 }],
      },
      {
        variantId: "slate",
        taxClass: "",
        amount: 2300,
        netAmount: 2300,
        taxAmount: 115,
        grossAmount: 2415,
        taxes: [{ rateId: "rate-b", amount: 115 }],
      },
    ],
    shipping: {
      taxClass: "",
      amount: 700,
      netAmount: 700,
      taxAmount: 35,
      grossAmount: 735,
      taxes: [{ rateId: "rate-shipping", amount: 35 }],
    },
    taxAmount: 380,
  };
  const resolveAdjustments = vi.fn(async (): Promise<CheckoutAdjustmentResolution> => ({
    shipping: 700,
    discount: 0,
    tax: 380,
    taxBreakdown,
    marketplaceShippingPackages: packages,
  }));
  const pricing = { request, marketplace, resolveAdjustments };
  resolveAdjustments.mockResolvedValueOnce({
    shipping: 0,
    discount: 0,
    tax: 0,
    marketplaceShippingPackages: [{ ...packages[0], variantIds: ["sand", "slate"] }],
  });
  await expect(getCheckoutQuote("tancommerce", "shopper:first", pricing)).rejects.toThrow();

  resolveAdjustments.mockResolvedValueOnce({
    shipping: 0,
    discount: 0,
    tax: 0,
    marketplaceShippingPackages: [packages[0], { ...packages[1], amount: 0 }],
  });
  await expect(getCheckoutQuote("tancommerce", "shopper:first", pricing)).rejects.toThrow();

  resolveAdjustments.mockResolvedValueOnce({
    shipping: 700,
    discount: 0,
    tax: 380,
    taxBreakdown,
    marketplaceShippingPackages: [packages[0], { ...packages[1], taxAmount: 34 }],
  });
  await expect(getCheckoutQuote("tancommerce", "shopper:first", pricing)).rejects.toThrow();

  resolveAdjustments.mockResolvedValueOnce({
    shipping: 700,
    discount: 0,
    tax: 0,
    marketplaceShippingPackages: packages,
  });
  await expect(getCheckoutQuote("tancommerce", "shopper:first", pricing)).rejects.toThrow(
    "Marketplace checkout is unavailable",
  );

  const quote = await getCheckoutQuote("tancommerce", "shopper:first", pricing);
  expect(resolveAdjustments).toHaveBeenLastCalledWith(
    expect.objectContaining({
      marketplaceFreeShippingSellerIds: ["a"],
      coupons: [expect.objectContaining({ code: "SELLER-SHIPPING", freeShipping: false })],
    }),
  );
  expect(quote).toMatchObject({
    payableAmount: 5680,
    adjustments: {
      shipping: 700,
      discount: 0,
      shippingPackages: [
        { id: "seller-a", amount: 0 },
        { id: "seller-b", amount: 700 },
      ],
    },
  });
  expect(JSON.stringify(quote)).not.toContain("undiscountedAmount");
  expect(JSON.stringify(quote)).not.toContain("sellerFreeShippingId");

  const attempt = await confirmCheckout(
    "tancommerce",
    "shopper:first",
    quote.version,
    randomUUID(),
    pricing,
  );
  const saved = await getAs(context, { collection: "checkout_attempt", id: attempt.id });
  expect(saved?.doc.marketplaceAllocation).toMatchObject({
    shipping: 700,
    payableAmount: 5680,
    shippingAllocations: [
      { packageId: "seller-a", sellerId: "a", amount: 0 },
      { packageId: "seller-b", sellerId: "b", amount: 700 },
    ],
    sellers: [
      { sellerId: "a", amount: 1840 },
      { sellerId: "b", amount: 2460 },
    ],
    platformAmount: 1380,
  });
  await prepareMarketplaceSellers();
  await paidMarketplace(attempt.id);
  await recordMarketplaceFulfillment({
    orderId: attempt.id,
    sellerId: "b",
    actor: "staff",
    expectedRevision: 0,
    evidenceRevision: "v1",
    units: [{ lineId: "slate", quantity: 1 }],
  });
  expect(
    await claimStripeSellerMovement({
      orderId: attempt.id,
      sellerId: "b",
      scope,
      resolveSellerSubject: sellerSubject,
    }),
  ).toMatchObject({ status: "claimed" });
  const rows = (await listAs(context, { collection: "marketplace_seller_movement" })).items;
  expect(rows[0]?.doc.movement).toMatchObject({ sellerId: "b", amount: 2460, paymentAmount: 5680 });
  const refund = (packageId: string, shipping: number) => ({
    orderId: attempt.id,
    actor: "staff",
    requestId: randomUUID(),
    exposureAcknowledged: true,
    selection: {
      kind: "partial" as const,
      lines: [],
      shipping,
      tax: 0,
      shippingPackages: [{ packageId, amount: shipping }],
    },
  });
  await expect(reserveMarketplaceRefund(refund("seller-a", 1))).rejects.toThrow();
  await expect(reserveMarketplaceRefund(refund("seller-b", 300))).resolves.toMatchObject({
    amount: 300,
  });
  const remaining = await previewMarketplaceRefund({
    orderId: attempt.id,
    actor: "staff",
    selection: {
      kind: "partial",
      shipping: 400,
      lines: [],
      tax: 0,
      shippingPackages: [{ packageId: "seller-b", amount: 400 }],
    },
  });
  expect(remaining).toMatchObject({
    amount: 400,
    sellerRecovery: [{ sellerId: "b", recovery: 400, commission: 0 }],
  });
  await expect(reserveMarketplaceRefund(refund("seller-b", 401))).rejects.toThrow();
  const taxRefund = {
    orderId: attempt.id,
    actor: "staff",
    exposureAcknowledged: true,
    selection: {
      kind: "partial" as const,
      lines: [],
      shipping: 0,
      tax: 35,
      taxComponents: [{ componentId: "shipping:seller-b", amount: 35 }],
    },
  };
  await expect(previewMarketplaceRefund(taxRefund)).resolves.toMatchObject({
    amount: 35,
    sellerRecovery: [{ sellerId: "b", recovery: 35, commission: 0 }],
  });
  await expect(
    reserveMarketplaceRefund({ ...taxRefund, requestId: randomUUID() }),
  ).resolves.toMatchObject({ amount: 35 });
  await expect(
    reserveMarketplaceRefund({ ...taxRefund, requestId: randomUUID() }),
  ).rejects.toThrow();
  expect(
    await previewMarketplaceRefund({
      orderId: attempt.id,
      actor: "staff",
      selection: { kind: "full" },
    }),
  ).toMatchObject({
    amount: 5345,
    sellerRecovery: [
      { sellerId: "a", recovery: 1840, commission: 690 },
      { sellerId: "b", recovery: 2125, commission: 690 },
    ],
  });
});

it("settles and refunds two sellers using destination gross for inclusive prices", async () => {
  await setItem(owner, "sand", 2);
  await setItem(owner, "slate", 1);
  await commitDocument("coupon", "seller-inclusive", {
    code: "SELLER-INCLUSIVE",
    discountType: "percent",
    amount: 1000,
    marketplaceSeller: { marketplaceId: "market-a", sellerId: "a" },
    published: false,
  });
  const lines = [
    { variantId: "sand", sellerId: "a" },
    { variantId: "slate", sellerId: "b" },
  ];
  const request = new Request(origin);
  const marketplace: MarketplaceCheckoutConfig = {
    allocateSellerTax: true,
    lockForCheckout: async () => {},
    resolveCouponOwners: async () => ({ marketplaceId: "market-a", lines }),
    resolve: async () => ({
      marketplaceId: "market-a",
      policyRevision: "v1",
      defaultCommissionBps: 3000,
      feeBearer: "platform",
      routing: "fulfillment",
      lines,
      discounts: [],
    }),
  };
  await applyCouponToCart("tancommerce", "shopper:first", "SELLER-INCLUSIVE", {
    request,
    marketplace,
  });
  const pricing = {
    request,
    marketplace,
    resolveAdjustments: async (
      input: Parameters<NonNullable<StripeCheckoutOptions["resolveAdjustments"]>>[0],
    ): Promise<CheckoutAdjustmentResolution> => {
      const applied = input.coupons?.[0] ?? input.coupon;
      const discounts = new Map(
        applied?.lineDiscounts.map(({ variantId, amount }) => [variantId, amount]),
      );
      const coupon = applied && {
        discount: applied.discount,
        lineDiscounts: input.items.map(({ variantId }) => ({
          variantId,
          amount: discounts.get(variantId) ?? 0,
        })),
      };
      const taxBreakdown = calculateCheckoutTax({
        items: input.items,
        ...(coupon ? { coupon } : null),
        taxClassSlugs: [],
        rates: [
          { id: "uk-standard", country: "GB", priority: 1, rateBps: 2000 },
          { id: "fr-standard", country: "FR", priority: 1, rateBps: 1900 },
        ],
        baseDestination: { country: "GB" },
        destination: { country: "FR" },
        priceBasis: "inclusive",
        shipping: { amount: 0, taxClass: { mode: "none" } },
      });
      return { shipping: 0, discount: 0, tax: taxBreakdown.taxAmount, taxBreakdown };
    },
  };
  const quote = await getCheckoutQuote("tancommerce", "shopper:first", pricing);
  const gross = new Map(
    quote.adjustments.taxBreakdown?.lines.map((line) => [line.variantId, line.grossAmount]),
  );
  const sellerAGross = gross.get("sand") ?? 0;
  const sellerBGross = gross.get("slate") ?? 0;
  expect(sellerAGross).toBe(4106);
  expect(sellerBGross).toBe(2281);
  expect(quote.payableAmount).toBe(sellerAGross + sellerBGross);
  const attempt = await confirmCheckout(
    "tancommerce",
    "shopper:first",
    quote.version,
    randomUUID(),
    pricing,
  );
  await prepareMarketplaceSellers();
  const { stripe } = await paidMarketplace(attempt.id);
  expect(stripe.creates[0]?.form.get("line_items[0][price_data][unit_amount]")).toBe(
    String(quote.payableAmount),
  );
  await recordMarketplaceFulfillment({
    orderId: attempt.id,
    sellerId: "a",
    actor: "staff",
    expectedRevision: 0,
    evidenceRevision: "v1",
    units: [{ lineId: "sand", quantity: 2 }],
  });
  await expect(
    claimStripeSellerMovement({
      orderId: attempt.id,
      sellerId: "a",
      scope,
      resolveSellerSubject: sellerSubject,
    }),
  ).resolves.toMatchObject({ status: "claimed" });
  const rows = (await listAs(context, { collection: "marketplace_seller_movement" })).items;
  expect(rows[0]?.doc.movement).toMatchObject({
    sellerId: "a",
    amount: 2874,
    paymentAmount: quote.payableAmount,
  });
  const first = await reserveMarketplaceRefund({
    orderId: attempt.id,
    actor: "staff",
    requestId: randomUUID(),
    exposureAcknowledged: true,
    selection: { kind: "partial", lines: [{ lineId: "sand", quantity: 1 }], shipping: 0, tax: 0 },
  });
  expect(first).toMatchObject({ amount: 2053 });
  const remainder = await previewMarketplaceRefund({
    orderId: attempt.id,
    actor: "staff",
    selection: { kind: "full" },
  });
  expect(first.amount + remainder.amount).toBe(quote.payableAmount);
});

it("records only an authorized, independently verified seller reversal for a succeeded refund", async () => {
  const { checkoutId } = await paidMarketplace();
  await recordMarketplaceFulfillment({
    orderId: checkoutId,
    sellerId: "a",
    actor: "staff",
    expectedRevision: 0,
    evidenceRevision: "v1",
    units: [{ lineId: "sand", quantity: 1 }],
  });
  const claim = await claimStripeSellerMovement({
    orderId: checkoutId,
    sellerId: "a",
    scope,
    resolveSellerSubject: sellerSubject,
  });
  if (claim.status !== "claimed") {
    throw new Error("movement claim failed");
  }
  const rows = (await listAs(context, { collection: "marketplace_seller_movement" })).items;
  const movement = z
    .object({
      transferGroup: z.string(),
      paymentIntentId: z.string(),
      paymentAmount: z.number(),
    })
    .parse(rows[0]?.doc.movement);
  let transferred = false;
  let reversed = false;
  let refundKey = "";
  let refundAmount = 0;
  let refundStatus = "succeeded";
  const calls: Array<string> = [];
  const transfer = () => ({
    id: "tr_123",
    object: "transfer",
    livemode: false,
    amount: 1610,
    amount_reversed: reversed ? 1610 : 0,
    reversed,
    currency: "usd",
    destination: "acct_sellera",
    source_transaction: "ch_123",
    transfer_group: movement.transferGroup,
    metadata: { tancommerceMovementId: claim.movementId },
  });
  const refund = () => ({
    id: "re_123",
    object: "refund",
    charge: "ch_123",
    payment_intent: movement.paymentIntentId,
    created: 1_797_360_000,
    amount: refundAmount,
    currency: "usd",
    status: refundStatus,
    metadata: { tancommerceRefundRequest: refundKey },
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (value: string | Request | URL, init?: RequestInit) => {
      const url = new URL(
        typeof value === "string" ? value : "url" in value ? value.url : value.href,
      );
      const method =
        init?.method ?? (typeof value !== "string" && "method" in value ? value.method : "GET");
      calls.push(`${method} ${url.pathname}`);
      if (url.pathname === "/v1/account") {
        return Response.json({ id: "acct_platform", object: "account" });
      }
      if (url.pathname.startsWith("/v1/payment_intents/")) {
        return Response.json({
          id: movement.paymentIntentId,
          object: "payment_intent",
          livemode: false,
          status: "succeeded",
          amount_received: movement.paymentAmount,
          currency: "usd",
          transfer_group: movement.transferGroup,
          latest_charge: "ch_123",
        });
      }
      if (url.pathname.startsWith("/v2/core/accounts/")) {
        return Response.json({
          id: "acct_sellera",
          object: "v2.core.account",
          livemode: false,
          closed: false,
          applied_configurations: ["recipient"],
          identity: { country: "US" },
          defaults: { currency: "usd" },
          configuration: {
            recipient: {
              applied: true,
              capabilities: { stripe_balance: { stripe_transfers: { status: "active" } } },
            },
          },
        });
      }
      if (url.pathname === "/v1/charges/ch_123") {
        return Response.json({
          id: "ch_123",
          object: "charge",
          livemode: false,
          paid: true,
          captured: true,
          amount_captured: movement.paymentAmount,
          amount_refunded: 0,
          currency: "usd",
          payment_intent: movement.paymentIntentId,
          transfer_data: null,
        });
      }
      if (url.pathname === "/v1/transfers" && method === "POST") {
        transferred = true;
        return Response.json(transfer());
      }
      if (url.pathname === "/v1/transfers/tr_123" && transferred) {
        return Response.json(transfer());
      }
      if (url.pathname === "/v1/transfers/tr_123/reversals/trr_123" && reversed) {
        return Response.json({
          id: "trr_123",
          object: "transfer_reversal",
          transfer: "tr_123",
          amount: 1610,
          currency: "usd",
        });
      }
      if (url.pathname === "/v1/refunds" && method === "GET") {
        return Response.json({ object: "list", data: [refund()], has_more: false });
      }
      if (url.pathname === "/v1/refunds" && method === "POST") {
        const form = new URLSearchParams(String(init?.body));
        refundKey = form.get("metadata[tancommerceRefundRequest]") ?? "";
        refundAmount = Number(form.get("amount"));
        return Response.json(refund());
      }
      return new Response(null, { status: 404 });
    }),
  );
  expect(
    await dispatchClaimedStripeSellerMovement({
      movementId: claim.movementId,
      token: claim.token,
      secretKey: "sk_test_fixture",
      resolveSellerSubject: sellerSubject,
    }),
  ).toMatchObject({ status: "submitted" });
  const requestId = randomUUID();
  await reserveMarketplaceRefund({
    orderId: checkoutId,
    requestId,
    actor: "staff",
    exposureAcknowledged: true,
    selection: { kind: "partial", lines: [{ lineId: "sand", quantity: 1 }], shipping: 0, tax: 0 },
  });
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_fixture");
  expect(
    await processStripeMarketplaceRefund({ orderId: checkoutId, requestId, scope }),
  ).toMatchObject({
    status: "observed",
    providerStatus: "succeeded",
  });
  const args = { orderId: checkoutId, requestId, scope, sellerId: "a", reversalId: "trr_123" };
  const authorize = vi.fn(async (input: { refundId: string; amount: number }) =>
    input.refundId === "re_123" && input.amount === 1610 ? "staff" : null,
  );
  calls.length = 0;
  expect(
    await recordStripeMarketplaceSellerRecovery({ ...args, authorize: async () => null }),
  ).toEqual({ status: "ineligible" });
  expect(calls).toEqual([]);
  expect(await recordStripeMarketplaceSellerRecovery({ ...args, authorize })).toEqual({
    status: "unavailable",
  });
  reversed = true;
  let authorizations = 0;
  expect(
    await recordStripeMarketplaceSellerRecovery({
      ...args,
      authorize: async () => (++authorizations === 1 ? "staff" : null),
    }),
  ).toEqual({ status: "ineligible" });
  expect(authorizations).toBe(2);
  expect(
    await recordStripeMarketplaceSellerRecovery({ ...args, sellerId: "b", authorize }),
  ).toEqual({ status: "ineligible" });
  expect(await recordStripeMarketplaceSellerRecovery({ ...args, authorize })).toEqual({
    status: "recorded",
    duplicate: false,
  });
  expect(await recordStripeMarketplaceSellerRecovery({ ...args, authorize })).toEqual({
    status: "recorded",
    duplicate: true,
  });
  expect(calls.every((call) => call.startsWith("GET "))).toBe(true);
  const { readMarketplaceRefundStatus } = await import("../src/marketplace-refund-dispatch.ts");
  expect(
    await readMarketplaceRefundStatus({
      orderId: checkoutId,
      requestId,
      authorize: async () => true,
    }),
  ).toMatchObject({ sellerRecoveryStatus: "recorded" });
  refundStatus = "failed";
  expect(
    await processStripeMarketplaceRefund({ orderId: checkoutId, requestId, scope }),
  ).toMatchObject({
    status: "observed",
    providerStatus: "failed",
  });
  expect(
    await readMarketplaceRefundStatus({
      orderId: checkoutId,
      requestId,
      authorize: async () => true,
    }),
  ).toMatchObject({ sellerRecoveryStatus: "manual_review_required" });
});
