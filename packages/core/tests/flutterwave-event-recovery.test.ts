import { createHmac, randomUUID } from "node:crypto";
import { getAs } from "@tanstack/cms-core/server";
import { expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import {
  createFlutterwavePaymentProvider,
  createFlutterwavePaymentVerifier,
} from "../../flutterwave/src/index.ts";
import { createScopedPaymentProviderRegistry } from "../src/payment-provider/registry.ts";
import { startProviderCheckout } from "../src/provider-checkout-start.ts";
import { ingestProviderEvent } from "../src/provider-event.ts";
import { processProviderPaymentEvent } from "../src/provider-payment-recovery.ts";
import { getCheckoutQuote } from "../src/checkout-quote.ts";
import { confirmCheckout } from "../src/checkout-store.ts";
import {
  beginSellerOnboarding,
  completeSellerOnboarding,
  refreshFlutterwaveSellerCapability,
} from "../src/marketplace-onboarding.ts";
import { recordMarketplaceFulfillment } from "../src/marketplace-fulfillment.ts";
import { processFlutterwaveMarketplaceOrder } from "../src/marketplace-flutterwave-movement.ts";
import type { FlutterwaveMarketplaceTransferAdapter } from "../src/marketplace-flutterwave-movement.ts";
import { confirmShopper, context, origin, owner, setItem } from "./checkout-fixture.ts";

it("settles one fixture payment only after signed delivery and account-bound v4 charge verification", async () => {
  await setItem(owner, "sand", 1);
  const attempt = await confirmShopper(owner);
  const scope = { marketplace: "shop", account: "merchant", environment: "test" } as const;
  const registry = createScopedPaymentProviderRegistry();
  const base = createFlutterwavePaymentProvider(scope);
  // This synthetic hosted adapter only seeds a persisted attempt; it does not claim a v4 checkout exists.
  registry.register(scope, {
    ...base,
    capabilities: { hostedCheckout: true },
    checkoutSupport: { currencies: ["USD"], paymentMethods: [], features: [] },
    initHostedCheckout: async () => ({
      provider: "flutterwave",
      url: "https://checkout.example/session",
    }),
  });
  expect(
    await startProviderCheckout(
      "tancommerce",
      "shopper:first",
      attempt.id,
      {
        registry,
        scope,
        providerId: "flutterwave",
        requirements: { style: "hosted", currency: "USD", paymentMethods: [], features: [] },
        successUrl: "https://shop.example/return",
        cancelUrl: "https://shop.example/cancel",
      },
      "buyer@example.com",
    ),
  ).toMatchObject({ status: "ready" });
  const attemptRow = await getAs(context, { collection: "checkout_attempt", id: attempt.id });
  if (!attemptRow) {
    throw new Error("attempt missing");
  }
  const reference = z
    .object({ reference: z.string() })
    .parse(attemptRow.doc.providerAttempt).reference;
  expect(reference).toMatch(/^flw-[a-f0-9]{38}$/);
  const charge = {
    id: "chg_123",
    reference,
    amount: 23,
    currency: "USD",
    status: "succeeded",
    refunded: false,
  };
  let owned = false;
  const verify = createFlutterwavePaymentVerifier({
    scope,
    clientId: "id",
    clientSecret: "secret",
    verifiedCurrencies: ["USD"],
    assertAccount: async () => true,
    assertPaymentOwnership: async () => owned,
    fetch: vi.fn(async (value) => {
      const url = new URL(String(value));
      if (url.hostname === "idp.flutterwave.com") {
        return Response.json({ access_token: "token", token_type: "Bearer", expires_in: 600 });
      }
      if (url.pathname === "/charges") {
        return Response.json({
          status: "success",
          data: [charge],
          meta: { page_info: { total: 1, current_page: 1, total_pages: 1 } },
        });
      }
      return Response.json({ status: "success", data: charge });
    }),
  });
  const body = JSON.stringify({
    id: "evt_123",
    type: "charge.completed",
    data: { reference, id: "chg_123" },
  });
  const secret = "test-secret";
  const signatureHeader = createHmac("sha256", secret).update(body).digest("base64");
  const recorded = await ingestProviderEvent({
    registry,
    scope,
    providerId: "flutterwave",
    rawBody: body,
    signatureHeader,
    secret,
  });
  if (recorded.status !== "recorded") {
    throw new Error("event missing");
  }
  const event = {
    eventId: recorded.eventId,
    providerId: "flutterwave",
    scope,
    eventTypes: ["charge.completed"],
    verify,
    retryAfterMs: 0,
  };
  expect(await processProviderPaymentEvent(event)).toBe("retry");
  expect(await getAs(context, { collection: "order", id: attempt.id })).toBeNull();
  owned = true;
  expect(await processProviderPaymentEvent(event)).toBe("processed");
  expect(await processProviderPaymentEvent(event)).toBe("processed");
  expect((await getAs(context, { collection: "order", id: attempt.id }))?.doc).toMatchObject({
    paymentStatus: "paid",
    providerPaymentIdentity: { provider: "flutterwave", paymentId: "chg_123" },
  });
  expect((await getAs(context, { collection: "product_variant", id: "sand" }))?.doc.inventory).toBe(
    3,
  );
}, 20_000);

it("settles signed Flutterwave marketplace events against the frozen two-seller route", async () => {
  await setItem(owner, "sand", 1);
  await setItem(owner, "slate", 1);
  const scope = { marketplace: "shop", account: "merchant", environment: "test" } as const;
  const sellers = [
    { sellerId: "seller-a", sellerSubject: "user-a", recipientId: "recipient_a", lineId: "sand" },
    { sellerId: "seller-b", sellerSubject: "user-b", recipientId: "recipient_b", lineId: "slate" },
  ];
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
        lines: sellers.map(({ sellerId, lineId }) => ({ variantId: lineId, sellerId })),
        discounts: [],
      }),
    },
  };
  const quote = await getCheckoutQuote("tancommerce", "shopper:first", pricing);
  const checkout = await confirmCheckout(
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
  const registry = createScopedPaymentProviderRegistry();
  const provider = createFlutterwavePaymentProvider(scope);
  registry.register(scope, {
    ...provider,
    capabilities: { hostedCheckout: true, sellerTransfers: true },
    checkoutSupport: {
      currencies: [quote.currency],
      paymentMethods: [],
      features: [],
      marketplace: [{ timing: "fulfillment", feeBearer: "platform" }],
    },
    initHostedCheckout: async () => ({
      provider: "flutterwave",
      url: "https://checkout.flutterwave.com/pay/session",
    }),
  });
  expect(
    await startProviderCheckout(
      "tancommerce",
      "shopper:first",
      checkout.id,
      {
        registry,
        scope,
        providerId: "flutterwave",
        requirements: {
          style: "hosted",
          currency: quote.currency,
          paymentMethods: [],
          features: [],
          marketplace: { timing: "fulfillment", feeBearer: "platform" },
        },
        successUrl: "https://shop.example/return",
        cancelUrl: "https://shop.example/cancel",
        marketplace: { resolveSellerSubjects: async () => subjects },
      },
      "buyer@example.com",
    ),
  ).toMatchObject({ status: "ready" });

  const attemptRow = await getAs(context, { collection: "checkout_attempt", id: checkout.id });
  if (!attemptRow) {
    throw new Error("attempt missing");
  }
  const reference = z
    .object({ reference: z.string() })
    .parse(attemptRow.doc.providerAttempt).reference;
  const paymentId = "chg_marketplace_123";
  const verify = vi.fn(
    async (input: { reference: string; amount: { amount: number; currency: string } }) => ({
      status: "verified_paid" as const,
      reference: input.reference,
      paymentId,
      amount: { ...input.amount },
    }),
  );
  const body = JSON.stringify({
    id: "evt_marketplace_123",
    type: "charge.completed",
    data: { id: paymentId, reference },
  });
  const secret = "test-secret";
  const signatureHeader = createHmac("sha256", secret).update(body).digest("base64");
  const recorded = await ingestProviderEvent({
    registry,
    scope,
    providerId: "flutterwave",
    rawBody: body,
    signatureHeader,
    secret,
  });
  if (recorded.status !== "recorded") {
    throw new Error("event missing");
  }

  expect(
    await processProviderPaymentEvent({
      eventId: recorded.eventId,
      providerId: "flutterwave",
      scope,
      eventTypes: ["charge.completed"],
      verify,
      retryAfterMs: 0,
    }),
  ).toBe("processed");

  expect((await getAs(context, { collection: "order", id: checkout.id }))?.doc).toMatchObject({
    paymentStatus: "paid",
    providerPaymentIdentity: { provider: "flutterwave", paymentId },
    marketplaceSettlementEventId: recorded.eventId,
  });
  expect((await getAs(context, { collection: "product_variant", id: "sand" }))?.doc.inventory).toBe(
    3,
  );
  expect(
    (await getAs(context, { collection: "product_variant", id: "slate" }))?.doc.inventory,
  ).toBe(3);

  for (const seller of sellers) {
    await recordMarketplaceFulfillment({
      orderId: checkout.id,
      sellerId: seller.sellerId,
      actor: "staff",
      expectedRevision: 0,
      evidenceRevision: "delivery-v1",
      units: [{ lineId: seller.lineId, quantity: 1 }],
    });
  }
  const submitOnce = vi.fn(async (input) => ({
    status: "observed" as const,
    transferId: `transfer_${input.sellerId}`,
    reference: input.reference,
    providerStatus: "SUCCESSFUL" as const,
    amount: input.amount,
  }));
  const adapter = {
    scope,
    senderId: "sender_platform",
    verifyPayment: vi.fn(async (input) => ({
      status: "verified_paid" as const,
      reference: input.reference,
      paymentId,
      amount: { ...input.amount },
    })),
    submitOnce,
    inspectByReference: vi.fn(async (input) => ({
      status: "observed" as const,
      transferId: `transfer_${input.sellerId}`,
      reference: input.reference,
      providerStatus: "SUCCESSFUL" as const,
      amount: input.amount,
    })),
  } satisfies FlutterwaveMarketplaceTransferAdapter;
  expect(
    await processFlutterwaveMarketplaceOrder({
      orderId: checkout.id,
      adapter,
      resolveSellerSubject: async ({ sellerId }) =>
        sellers.find((seller) => seller.sellerId === sellerId)?.sellerSubject ?? null,
    }),
  ).toMatchObject({
    status: "processed",
    sellers: [{ status: "observed" }, { status: "observed" }],
  });
  expect(adapter.verifyPayment).toHaveBeenCalledTimes(2);
  expect(submitOnce).toHaveBeenCalledTimes(2);
});
