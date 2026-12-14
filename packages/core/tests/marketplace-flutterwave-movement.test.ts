import { createHash, randomUUID } from "node:crypto";
import { commitDocument, getAs, getStorage } from "@tanstack/cms-core/server";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { getCheckoutQuote } from "../src/checkout-quote.ts";
import { confirmCheckout } from "../src/checkout-store.ts";
import {
  beginSellerOnboarding,
  bindFlutterwaveMarketplaceDestinations,
  completeSellerOnboarding,
  refreshFlutterwaveSellerCapability,
} from "../src/marketplace-onboarding.ts";
import {
  processFlutterwaveMarketplaceOrder,
  processFlutterwaveMarketplaceSellerMovement,
  recoverFlutterwaveMarketplaceOrders,
  readFlutterwaveSellerTransferObservation,
} from "../src/marketplace-flutterwave-movement.ts";
import type { FlutterwaveMarketplaceTransferAdapter } from "../src/marketplace-flutterwave-movement.ts";
import { recordMarketplaceFulfillment } from "../src/marketplace-fulfillment.ts";
import { readMarketplaceSellerOrder } from "../src/marketplace-seller-order.ts";
import { providerCheckoutIdentityKey } from "../src/provider-checkout-start.ts";
import { context, origin, owner, setItem } from "./checkout-fixture.ts";

const scope = { marketplace: "market-a", account: "flw-merchant", environment: "test" } as const;
const sellers = [
  { sellerId: "a", sellerSubject: "user-a", recipientId: "recipient_a", lineId: "sand" },
  { sellerId: "b", sellerSubject: "user-b", recipientId: "recipient_b", lineId: "slate" },
];

afterEach(() => vi.unstubAllGlobals());

function hash(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

async function paidFlutterwaveOrder() {
  await setItem(owner, "sand", 1);
  await setItem(owner, "slate", 1);
  const pricing = {
    request: new Request(origin),
    marketplace: {
      lockForCheckout: async () => {},
      resolve: async () => ({
        marketplaceId: scope.marketplace,
        policyRevision: "policy-v1",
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
  for (const seller of sellers) {
    const identity = {
      scope,
      providerId: "flutterwave",
      sellerId: seller.sellerId,
      sellerSubject: seller.sellerSubject,
      currency: quote.currency,
    };
    const challenge = await beginSellerOnboarding({
      ...identity,
      actor: "staff",
      expiresInMs: 60_000,
    });
    expect(
      await completeSellerOnboarding({
        ...identity,
        token: challenge.token,
        verify: async () => ({
          providerAccountRef: seller.recipientId,
          country: "NG",
          currency: quote.currency,
          proofId: `proof-${seller.sellerId}`,
        }),
      }),
    ).toMatchObject({ status: "associated" });
    expect(
      await refreshFlutterwaveSellerCapability({
        ...identity,
        inspect: async () => true,
      }),
    ).toMatchObject({ status: "capability_active" });
  }
  const subjects = sellers.map(({ sellerId, sellerSubject }) => ({ sellerId, sellerSubject }));
  expect(
    await bindFlutterwaveMarketplaceDestinations({
      checkoutId: attempt.id,
      scope,
      resolveSellerSubjects: async () => subjects,
    }),
  ).toMatchObject({ status: "bound" });

  const attemptRow = await getAs(context, { collection: "checkout_attempt", id: attempt.id });
  if (!attemptRow) {
    throw new Error("Checkout attempt missing");
  }
  const reference = `flw-${"a".repeat(38)}`;
  const paymentId = "fw_tx_123";
  await commitDocument(
    "checkout_attempt",
    attempt.id,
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
        environment: scope.environment,
        reference,
      },
      providerReferenceKey: providerCheckoutIdentityKey(
        "flutterwave",
        scope,
        reference,
        "reference",
      ),
      paymentStatus: "paid",
      reservationState: "consumed",
    },
    { ctx: context },
  );
  await commitDocument(
    "order",
    attempt.id,
    {
      checkoutAttemptId: attempt.id,
      orderNumber: attempt.id,
      amount: quote.payableAmount,
      currency: quote.currency,
      items: quote.items,
      fulfillmentStatus: "ready",
      status: "paid",
      paymentStatus: "paid",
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
      published: false,
    },
    { ctx: context },
  );
  return {
    orderId: attempt.id,
    checkoutReference: reference,
    paymentId,
    amount: quote.payableAmount,
    currency: quote.currency,
  };
}

async function fulfillSeller(orderId: string, sellerId: "a" | "b") {
  const seller = sellers.find((item) => item.sellerId === sellerId);
  if (!seller) {
    throw new Error("Seller fixture missing");
  }
  await recordMarketplaceFulfillment({
    orderId,
    sellerId,
    actor: "staff",
    expectedRevision: 0,
    evidenceRevision: "delivery-v1",
    units: [{ lineId: seller.lineId, quantity: 1 }],
  });
}

function adapterFor(
  value: Awaited<ReturnType<typeof paidFlutterwaveOrder>>,
  submitOnce: FlutterwaveMarketplaceTransferAdapter["submitOnce"],
  inspectByReference: FlutterwaveMarketplaceTransferAdapter["inspectByReference"],
) {
  return {
    scope,
    senderId: "sender_platform",
    verifyPayment: vi.fn(async (input) =>
      input.reference === value.checkoutReference
        ? {
            status: "verified_paid" as const,
            reference: input.reference,
            paymentId: value.paymentId,
            amount: { amount: value.amount, currency: value.currency },
          }
        : { status: "unresolved" as const },
    ),
    submitOnce: vi.fn(submitOnce),
    inspectByReference: vi.fn(inspectByReference),
  } satisfies FlutterwaveMarketplaceTransferAdapter;
}

const resolveSellerSubject = async ({ sellerId }: { sellerId: string }) =>
  sellers.find((seller) => seller.sellerId === sellerId)?.sellerSubject ?? null;

it("dispatches only a fulfilled seller share after independent checkout payment readback", async () => {
  const order = await paidFlutterwaveOrder();
  const submitOnce = vi.fn(async (input) => ({
    status: "observed" as const,
    transferId: `transfer_${input.sellerId}`,
    reference: input.reference,
    providerStatus: "SUCCESSFUL" as const,
    amount: input.amount,
  }));
  const inspectByReference = vi.fn(async (input) => ({
    status: "observed" as const,
    transferId: `transfer_${input.sellerId}`,
    reference: input.reference,
    providerStatus: "SUCCESSFUL" as const,
    amount: input.amount,
  }));
  const adapter = adapterFor(order, submitOnce, inspectByReference);

  expect(
    await processFlutterwaveMarketplaceSellerMovement({
      orderId: order.orderId,
      sellerId: "a",
      adapter,
      resolveSellerSubject,
    }),
  ).toEqual({ status: "ineligible" });
  expect(submitOnce).not.toHaveBeenCalled();

  await fulfillSeller(order.orderId, "a");
  expect(
    await processFlutterwaveMarketplaceSellerMovement({
      orderId: order.orderId,
      sellerId: "a",
      adapter,
      resolveSellerSubject,
    }),
  ).toMatchObject({ status: "observed", providerStatus: "SUCCESSFUL" });
  expect(adapter.verifyPayment).toHaveBeenCalledWith({
    reference: order.checkoutReference,
    amount: { amount: order.amount, currency: order.currency },
  });
  expect(submitOnce).toHaveBeenCalledOnce();
  expect(submitOnce.mock.calls[0]?.[0]).toMatchObject({
    sellerId: "a",
    recipientId: "recipient_a",
    senderId: "sender_platform",
    amount: { amount: 1610, currency: order.currency },
  });
  await fulfillSeller(order.orderId, "b");
  expect(
    await processFlutterwaveMarketplaceOrder({
      orderId: order.orderId,
      adapter,
      resolveSellerSubject,
    }),
  ).toMatchObject({
    status: "processed",
    sellers: [
      { sellerId: "a", status: "observed", providerStatus: "SUCCESSFUL" },
      { sellerId: "b", status: "observed", providerStatus: "SUCCESSFUL" },
    ],
  });
  expect(submitOnce).toHaveBeenCalledTimes(2);
  expect(submitOnce.mock.calls[1]?.[0]).toMatchObject({
    sellerId: "b",
    recipientId: "recipient_b",
    amount: { amount: 1610, currency: order.currency },
  });
});

it("reconciles an uncertain transfer without resubmitting and exposes only a seller-safe status", async () => {
  const order = await paidFlutterwaveOrder();
  await fulfillSeller(order.orderId, "a");
  const submitOnce = vi.fn(async () => ({ status: "unknown" as const }));
  const inspectByReference = vi.fn(async (input) => ({
    status: "observed" as const,
    transferId: "transfer_a",
    reference: input.reference,
    providerStatus: "PENDING" as const,
    amount: input.amount,
  }));
  const adapter = adapterFor(order, submitOnce, inspectByReference);
  expect(
    await processFlutterwaveMarketplaceSellerMovement({
      orderId: order.orderId,
      sellerId: "a",
      adapter,
      resolveSellerSubject,
    }),
  ).toEqual({ status: "unknown" });
  expect(
    await processFlutterwaveMarketplaceSellerMovement({
      orderId: order.orderId,
      sellerId: "a",
      adapter,
      resolveSellerSubject,
    }),
  ).toMatchObject({ status: "observed", providerStatus: "PENDING" });
  expect(submitOnce).toHaveBeenCalledOnce();
  const attempt = await getAs(context, { collection: "checkout_attempt", id: order.orderId });
  const paidOrder = await getAs(context, { collection: "order", id: order.orderId });
  if (!attempt || !paidOrder) {
    throw new Error("Paid order fixture missing");
  }
  const storage = await getStorage();
  expect(
    await storage.transaction((transaction) =>
      readFlutterwaveSellerTransferObservation({
        transaction,
        orderId: order.orderId,
        checkoutId: order.orderId,
        sellerId: "a",
        marketplaceId: scope.marketplace,
        amount: 1610,
        currency: order.currency,
        attempt: attempt.doc,
        order: paidOrder.doc,
      }),
    ),
  ).toMatchObject({ status: "transfer_observed", providerStatus: "PENDING" });
  const sellerOrder = await readMarketplaceSellerOrder({
    orderId: order.orderId,
    sellerId: "a",
    authorize: async () => true,
  });
  expect(sellerOrder).toMatchObject({
    flutterwaveTransfer: { status: "transfer_observed", providerStatus: "PENDING" },
  });
  expect(JSON.stringify(sellerOrder)).not.toContain("recipient_a");
  expect(JSON.stringify(sellerOrder)).not.toContain("sender_platform");
});

it("reclaims only a transfer proven not to have reached the provider", async () => {
  const order = await paidFlutterwaveOrder();
  await fulfillSeller(order.orderId, "a");
  const submitOnce = vi
    .fn<FlutterwaveMarketplaceTransferAdapter["submitOnce"]>()
    .mockResolvedValueOnce({ status: "not_started" })
    .mockImplementationOnce(async (input) => ({
      status: "observed",
      transferId: "transfer_a",
      reference: input.reference,
      providerStatus: "SUCCESSFUL",
      amount: input.amount,
    }));
  const adapter = adapterFor(order, submitOnce, async () => ({ status: "unresolved" }));
  expect(
    await processFlutterwaveMarketplaceSellerMovement({
      orderId: order.orderId,
      sellerId: "a",
      adapter,
      resolveSellerSubject,
    }),
  ).toEqual({ status: "not_started" });
  expect(
    await processFlutterwaveMarketplaceSellerMovement({
      orderId: order.orderId,
      sellerId: "a",
      adapter,
      resolveSellerSubject,
    }),
  ).toMatchObject({ status: "observed", providerStatus: "SUCCESSFUL" });
  expect(submitOnce).toHaveBeenCalledTimes(2);
});

it("recovers paged paid Flutterwave orders and dispatches both fulfilled seller shares", async () => {
  const order = await paidFlutterwaveOrder();
  await fulfillSeller(order.orderId, "a");
  await fulfillSeller(order.orderId, "b");
  const submitOnce = vi.fn(async (input) => ({
    status: "observed" as const,
    transferId: `transfer_${input.sellerId}`,
    reference: input.reference,
    providerStatus: "SUCCESSFUL" as const,
    amount: input.amount,
  }));
  const adapter = adapterFor(order, submitOnce, async () => ({ status: "unresolved" }));

  const result = await recoverFlutterwaveMarketplaceOrders({
    adapter,
    resolveSellerSubject,
    limit: 1,
  });

  expect(result).toMatchObject({
    nextCursor: null,
    items: [
      {
        orderId: order.orderId,
        status: "processed",
        sellers: [
          { sellerId: "a", status: "observed", providerStatus: "SUCCESSFUL" },
          { sellerId: "b", status: "observed", providerStatus: "SUCCESSFUL" },
        ],
      },
    ],
  });
  expect(submitOnce).toHaveBeenCalledTimes(2);
});

it("rechecks the seller binding before dispatch and fails closed on subject substitution", async () => {
  const order = await paidFlutterwaveOrder();
  await fulfillSeller(order.orderId, "a");
  const submitOnce = vi.fn(async () => ({ status: "unknown" as const }));
  const adapter = adapterFor(order, submitOnce, async () => ({ status: "unresolved" }));
  expect(
    await processFlutterwaveMarketplaceSellerMovement({
      orderId: order.orderId,
      sellerId: "a",
      adapter,
      resolveSellerSubject: async () => "user-b",
    }),
  ).toEqual({ status: "ineligible" });
  expect(submitOnce).not.toHaveBeenCalled();
});
