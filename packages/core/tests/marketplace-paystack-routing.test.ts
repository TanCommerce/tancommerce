import { randomUUID } from "node:crypto";
import { commitDocument, getAs } from "@tanstack/cms-core/server";
import { expect, it } from "vite-plus/test";
import { z } from "zod";
import { getCheckoutQuote } from "../src/checkout-quote.ts";
import { confirmCheckout } from "../src/checkout-store.ts";
import { createScopedPaymentProviderRegistry } from "../src/payment-provider/registry.ts";
import { startProviderCheckout } from "../src/provider-checkout-start.ts";
import {
  beginSellerOnboarding,
  bindPaystackMarketplaceDestinations,
  completeSellerOnboarding,
  preparePaystackMarketplaceDestinations,
  readPaystackMarketplaceRouting,
  readStripeMarketplaceRouting,
  refreshPaystackSellerCapability,
} from "../src/marketplace-onboarding.ts";
import { context, origin, owner, setItem } from "./checkout-fixture.ts";

const scope = { marketplace: "market-a", account: "463433", environment: "test" } as const;
const subjects = [
  { sellerId: "a", sellerSubject: "user-a" },
  { sellerId: "b", sellerSubject: "user-b" },
];

it("derives Paystack split destinations from the frozen allocation and seller-bound provider proofs", async () => {
  for (const variantId of ["sand", "slate"]) {
    const row = await getAs(context, { collection: "product_variant", id: variantId });
    if (!row) {
      throw new Error("variant missing");
    }
    await commitDocument(
      "product_variant",
      variantId,
      { ...row.doc, currency: "NGN" },
      { ctx: context },
    );
    await setItem(owner, variantId, 1);
  }
  const pricing = {
    request: new Request(origin),
    marketplace: {
      lockForCheckout: async () => {},
      resolve: async () => ({
        marketplaceId: "market-a",
        policyRevision: "v1",
        defaultCommissionBps: 3000,
        feeBearer: "platform" as const,
        routing: "payment" as const,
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
  const args = { checkoutId: attempt.id, scope, resolveSellerSubjects: async () => subjects };
  expect(await preparePaystackMarketplaceDestinations(args)).toEqual({ status: "unavailable" });
  for (const seller of subjects) {
    const identity = { ...seller, scope, providerId: "paystack", currency: "NGN" };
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
          providerAccountRef: `ACCT_seller${seller.sellerId}`,
          country: "NG",
          currency: "NGN",
          proofId: `proof-${seller.sellerId}`,
        }),
      }),
    ).toMatchObject({ status: "associated" });
    expect(
      await refreshPaystackSellerCapability({
        ...identity,
        inspect: async () => ({ status: "active" }),
      }),
    ).toMatchObject({ status: "capability_active" });
  }
  expect(await preparePaystackMarketplaceDestinations(args)).toMatchObject({
    status: "ready",
    currency: "NGN",
    sellers: [
      { sellerId: "a", recipientId: "ACCT_sellera", amount: 1610 },
      { sellerId: "b", recipientId: "ACCT_sellerb", amount: 1610 },
    ],
  });
  expect(
    await preparePaystackMarketplaceDestinations({
      ...args,
      resolveSellerSubjects: async () => [{ ...subjects[0], sellerSubject: "wrong" }, subjects[1]],
    }),
  ).toEqual({ status: "unavailable" });
  expect(await bindPaystackMarketplaceDestinations(args)).toEqual({
    status: "bound",
    duplicate: false,
  });
  expect(await bindPaystackMarketplaceDestinations(args)).toEqual({
    status: "bound",
    duplicate: true,
  });
  const saved = await getAs(context, { collection: "checkout_attempt", id: attempt.id });
  if (!saved) {
    throw new Error("checkout missing");
  }
  expect(readPaystackMarketplaceRouting(saved.doc, attempt.id, scope)).toMatchObject({
    currency: "NGN",
    payableAmount: 4600,
    platformAmount: 1380,
    routing: "payment",
    feeBearer: "platform",
    sellers: [
      { sellerId: "a", recipientId: "ACCT_sellera", amount: 1610 },
      { sellerId: "b", recipientId: "ACCT_sellerb", amount: 1610 },
    ],
  });
  expect(() => readStripeMarketplaceRouting(saved.doc, attempt.id, scope)).toThrow();

  const registry = createScopedPaymentProviderRegistry();
  registry.register(scope, {
    id: "paystack",
    label: "Paystack",
    scope,
    capabilities: { hostedCheckout: true, splits: true },
    checkoutSupport: {
      currencies: ["NGN"],
      paymentMethods: [],
      features: [],
      marketplace: [{ timing: "payment", feeBearer: "platform" }],
    },
    initHostedCheckout: async () => {
      throw new Error("Marketplace checkout must use split initialization.");
    },
    async initHostedMarketplaceCheckout(input, plan) {
      expect(input.amount).toEqual({ amount: 4600, currency: "NGN" });
      expect(plan).toMatchObject({
        allocation: {
          currency: "NGN",
          payableAmount: 4600,
          platformAmount: 1380,
          routing: "payment",
          feeBearer: "platform",
          sellers: [
            { sellerId: "a", amount: 1610 },
            { sellerId: "b", amount: 1610 },
          ],
        },
        destinations: [
          { sellerId: "a", subaccount: "ACCT_sellera" },
          { sellerId: "b", subaccount: "ACCT_sellerb" },
        ],
      });
      return {
        provider: "paystack",
        url: "https://checkout.paystack.com/two-seller-fixture",
        sessionId: "two-seller-session",
      };
    },
    async verifyWebhook() {
      return null;
    },
  });
  expect(
    await startProviderCheckout(
      "tancommerce",
      "shopper:first",
      attempt.id,
      {
        registry,
        scope,
        providerId: "paystack",
        requirements: {
          style: "hosted",
          currency: "NGN",
          paymentMethods: [],
          features: [],
          marketplace: { timing: "payment", feeBearer: "platform" },
        },
        successUrl: "https://store.example/return",
        cancelUrl: "https://store.example/cancel",
        marketplace: { resolveSellerSubjects: async () => subjects },
      },
      "buyer@example.com",
    ),
  ).toMatchObject({
    status: "ready",
    checkoutId: attempt.id,
    url: "https://checkout.paystack.com/two-seller-fixture",
  });

  const tampered = z
    .looseObject({ sellers: z.array(z.looseObject({ amount: z.number() })) })
    .parse(saved.doc.marketplaceRouting);
  tampered.sellers[0].amount = 1;
  expect(() =>
    readPaystackMarketplaceRouting(
      { ...saved.doc, marketplaceRouting: z.json().parse(tampered) },
      attempt.id,
      scope,
    ),
  ).toThrow();
});
