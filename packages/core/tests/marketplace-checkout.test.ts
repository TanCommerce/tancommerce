import { randomUUID } from "node:crypto";
import { commitDocument, getAs, listAs } from "@tanstack/cms-core/server";
import { expect, it, vi } from "vite-plus/test";
import { getCheckoutQuote } from "../src/checkout-quote.ts";
import { confirmCheckout } from "../src/checkout-store.ts";
import { calculateMarketplaceRefund } from "../src/marketplace-refund-allocation.ts";
import type { MarketplaceCheckoutConfig } from "../src/types.ts";
import {
  confirmShopper,
  context,
  op,
  origin,
  owner,
  setItem,
  start,
  stripeFixture,
  writeVariant,
} from "./checkout-fixture.ts";

it("binds the server-resolved marketplace to the quote and private allocation", async () => {
  await setItem(owner, "sand", 1);
  let marketplaceId = "market-a";
  const marketplace = {
    lockForCheckout: async () => {},
    resolve: async () => ({
      marketplaceId,
      policyRevision: "v1",
      defaultCommissionBps: 1000,
      feeBearer: "platform" as const,
      routing: "payment" as const,
      lines: [{ variantId: "sand", sellerId: "seller-a" }],
      discounts: [],
    }),
  };
  const pricing = { request: new Request(origin), marketplace };
  const first = await getCheckoutQuote("tancommerce", "shopper:first", pricing);
  expect(JSON.stringify(first)).not.toContain("market-a");
  marketplaceId = "market-b";
  const second = await getCheckoutQuote("tancommerce", "shopper:first", pricing);
  expect(second.version).not.toBe(first.version);
  await expect(
    confirmCheckout("tancommerce", "shopper:first", first.version, randomUUID(), pricing),
  ).rejects.toThrow("changed");
  const attempt = await confirmCheckout(
    "tancommerce",
    "shopper:first",
    second.version,
    randomUUID(),
    pricing,
  );
  const stored = await getAs(context, { collection: "checkout_attempt", id: attempt.id });
  expect(stored?.doc.marketplaceAllocation).toMatchObject({ marketplaceId: "market-b" });
}, 20_000);

it("freezes the server-resolved product commission in a marketplace allocation", async () => {
  await setItem(owner, "sand", 1);
  const pricing = {
    request: new Request(origin),
    marketplace: {
      lockForCheckout: async () => {},
      resolve: async () => ({
        marketplaceId: "market-a",
        policyRevision: "v1",
        defaultCommissionBps: 1000,
        feeBearer: "platform" as const,
        routing: "payment" as const,
        lines: [{ variantId: "sand", sellerId: "seller-a", productCommissionBps: 1250 }],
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
  const stored = await getAs(context, { collection: "checkout_attempt", id: attempt.id });

  expect(stored?.doc.marketplaceAllocation).toMatchObject({
    ranges: [{ lineId: "sand", sellerId: "seller-a", commissionBps: 1250 }],
  });
}, 20_000);

it("rejects an invalid server-resolved product commission before confirming an allocation", async () => {
  await setItem(owner, "sand", 1);
  const pricing = {
    request: new Request(origin),
    marketplace: {
      lockForCheckout: async () => {},
      resolve: async () => ({
        marketplaceId: "market-a",
        policyRevision: "v1",
        defaultCommissionBps: 1000,
        feeBearer: "platform" as const,
        routing: "payment" as const,
        lines: [{ variantId: "sand", sellerId: "seller-a", productCommissionBps: 10_001 }],
        discounts: [],
      }),
    },
  };

  await expect(getCheckoutQuote("tancommerce", "shopper:first", pricing)).rejects.toThrow(
    "Marketplace checkout is unavailable",
  );
  expect((await listAs(context, { collection: "checkout_attempt" })).items).toHaveLength(0);
}, 20_000);

it("keeps ordinary checkout attempts free of marketplace allocation state", async () => {
  await setItem(owner, "sand", 1);
  const result = await confirmShopper(owner);
  const attempt = await getAs(context, { collection: "checkout_attempt", id: result.id });
  expect(attempt?.doc.marketplaceAllocation).toEqual({});
  const stripe = stripeFixture();
  expect((await start(owner, result.id)).status).toBe(200);
  expect(stripe.creates).toHaveLength(1);
});

it("returns an explicit unsupported outcome for zero-total marketplace confirmation", async () => {
  await setItem(owner, "sand", 1);
  const pricing = {
    request: new Request(origin),
    resolveAdjustments: async () => ({ shipping: 0, discount: 2300, tax: 0 }),
    marketplace: {
      lockForCheckout: async () => {},
      resolve: async () => ({
        marketplaceId: "market-a",
        policyRevision: "v1",
        defaultCommissionBps: 1000,
        feeBearer: "platform" as const,
        routing: "payment" as const,
        lines: [{ variantId: "sand", sellerId: "seller-a" }],
        discounts: [{ id: "full-discount", amount: 2300, eligibleLineIds: ["sand"] }],
      }),
    },
  };
  await expect(getCheckoutQuote("tancommerce", "shopper:first", pricing)).rejects.toThrow(
    "Zero-total marketplace checkout is not supported yet",
  );
}, 20_000);

it("returns an explicit unsupported outcome for marketplace backorders", async () => {
  await writeVariant("sand", { inventory: 0, backorders: "notify" });
  expect((await setItem(owner, "sand", 1)).status).toBe(200);
  const pricing = {
    request: new Request(origin),
    marketplace: {
      lockForCheckout: async () => {},
      resolve: async () => ({
        marketplaceId: "market-a",
        policyRevision: "v1",
        defaultCommissionBps: 1000,
        feeBearer: "platform" as const,
        routing: "payment" as const,
        lines: [{ variantId: "sand", sellerId: "seller-a" }],
        discounts: [],
      }),
    },
  };
  const quote = await getCheckoutQuote("tancommerce", "shopper:first", pricing);

  await expect(
    confirmCheckout("tancommerce", "shopper:first", quote.version, randomUUID(), pricing),
  ).rejects.toThrow("Marketplace checkout does not support backordered items yet");
  expect((await listAs(context, { collection: "checkout_attempt" })).items).toHaveLength(0);
}, 20_000);

it("rejects inclusive-price marketplace checkout before resolving seller allocation", async () => {
  await setItem(owner, "sand", 1);
  const resolve = vi.fn(async () => ({
    marketplaceId: "market-a",
    policyRevision: "v1",
    defaultCommissionBps: 1000,
    feeBearer: "platform" as const,
    routing: "payment" as const,
    lines: [{ variantId: "sand", sellerId: "seller-a" }],
    discounts: [],
  }));
  const pricing = {
    request: new Request(origin),
    marketplace: { lockForCheckout: async () => {}, resolve },
    resolveAdjustments: async () => ({
      shipping: 0,
      discount: 0,
      tax: 209,
      taxBreakdown: {
        priceBasis: "inclusive" as const,
        lines: [
          {
            variantId: "sand",
            taxClass: "",
            amount: 2300,
            netAmount: 2091,
            taxes: [{ rateId: "standard-us", amount: 209 }],
            taxAmount: 209,
            grossAmount: 2300,
          },
        ],
        shipping: {
          taxClass: null,
          amount: 0,
          netAmount: 0,
          taxes: [],
          taxAmount: 0,
          grossAmount: 0,
        },
        taxAmount: 209,
      },
    }),
  };

  await expect(getCheckoutQuote("tancommerce", "shopper:first", pricing)).rejects.toThrow(
    "Inclusive product tax requires seller tax allocation for marketplace checkout.",
  );
  expect(resolve).not.toHaveBeenCalled();
}, 20_000);

it("keeps exempt inclusive-price checkout outside marketplace allocation", async () => {
  await setItem(owner, "sand", 1);
  const resolve = vi.fn(async () => ({
    marketplaceId: "market-a",
    policyRevision: "v1",
    defaultCommissionBps: 1000,
    feeBearer: "platform" as const,
    routing: "payment" as const,
    lines: [{ variantId: "sand", sellerId: "seller-a" }],
    discounts: [],
  }));
  const pricing = {
    request: new Request(origin),
    marketplace: { lockForCheckout: async () => {}, resolve },
    resolveAdjustments: async () => ({
      shipping: 0,
      discount: 0,
      tax: 0,
      taxBreakdown: {
        priceBasis: "inclusive" as const,
        lines: [
          {
            variantId: "sand",
            taxClass: "",
            baseTaxAmount: 383,
            amount: 2300,
            netAmount: 1917,
            taxes: [],
            taxAmount: 0,
            grossAmount: 1917,
          },
        ],
        shipping: {
          taxClass: null,
          amount: 0,
          netAmount: 0,
          taxes: [],
          taxAmount: 0,
          grossAmount: 0,
        },
        taxAmount: 0,
      },
    }),
  };

  await expect(getCheckoutQuote("tancommerce", "shopper:first", pricing)).rejects.toThrow(
    "Inclusive product tax requires seller tax allocation for marketplace checkout.",
  );
  expect(resolve).not.toHaveBeenCalled();
}, 20_000);

it("does not start an ordinary Stripe payment when orphaned marketplace routing exists", async () => {
  await setItem(owner, "sand", 1);
  const result = await confirmShopper(owner);
  const attempt = await getAs(context, { collection: "checkout_attempt", id: result.id });
  if (!attempt) {
    throw new Error("missing attempt");
  }
  await commitDocument(
    "checkout_attempt",
    result.id,
    { ...attempt.doc, marketplaceRouting: { provider: "stripe" } },
    { ctx: context },
  );
  const stripe = stripeFixture();
  expect((await start(owner, result.id)).status).not.toBe(200);
  expect(stripe.creates).toHaveLength(0);
}, 20_000);

it("binds a private seller allocation to the reviewed quote and reserves it without starting Stripe", async () => {
  await setItem(owner, "sand", 1);
  await setItem(owner, "slate", 1);
  let revision = "policy-1";
  const lockForCheckout = vi.fn(async () => {});
  const marketplace = {
    lockForCheckout,
    resolve: async () => ({
      marketplaceId: "market-a",
      policyRevision: revision,
      defaultCommissionBps: 3000,
      feeBearer: "platform" as const,
      routing: "payment" as const,
      lines: [
        { variantId: "sand", sellerId: "seller-a" },
        { variantId: "slate", sellerId: "seller-b" },
      ],
      discounts: [],
    }),
  };
  const pricing = { request: new Request(origin), marketplace };
  const quote = await getCheckoutQuote("tancommerce", "shopper:first", pricing);
  expect(JSON.stringify(quote)).not.toContain("seller-a");
  revision = "policy-2";
  await expect(
    confirmCheckout("tancommerce", "shopper:first", quote.version, randomUUID(), pricing),
  ).rejects.toThrow("changed");
  const current = await getCheckoutQuote("tancommerce", "shopper:first", pricing);
  expect(current.version).not.toBe(quote.version);
  const result = await confirmCheckout(
    "tancommerce",
    "shopper:first",
    current.version,
    randomUUID(),
    pricing,
  );
  expect(lockForCheckout).toHaveBeenCalledTimes(2);
  const attempt = await getAs(context, { collection: "checkout_attempt", id: result.id });
  expect(attempt?.doc.marketplaceAllocation).toMatchObject({
    marketplaceId: "market-a",
    policyRevision: "policy-2",
    sellers: [
      { sellerId: "seller-a", amount: 1610 },
      { sellerId: "seller-b", amount: 1610 },
    ],
    platformAmount: 1380,
  });
  expect(
    calculateMarketplaceRefund(
      attempt?.doc.marketplaceAllocation,
      { units: [], shipping: 0, tax: 0 },
      { kind: "partial", lines: [{ lineId: "sand", quantity: 1 }], shipping: 0, tax: 0 },
    ),
  ).toMatchObject({
    amount: 2300,
    sellers: [{ sellerId: "seller-a", recovery: 1610, commission: 690 }],
  });
  const read = await op("get", {
    token: owner,
    input: { collection: "checkout_attempt", id: result.id },
  });
  expect(await read.json()).toEqual({ result: null });
  const stripe = stripeFixture();
  const response = await start(owner, result.id);
  expect(response.status).not.toBe(200);
  expect(stripe.creates).toHaveLength(0);
  if (!attempt) {
    throw new Error("Missing checkout attempt");
  }
  await commitDocument(
    "checkout_attempt",
    result.id,
    { ...attempt.doc, marketplaceAllocation: {} },
    { ctx: context },
  );
  expect((await start(owner, result.id)).status).not.toBe(200);
  expect(stripe.creates).toHaveLength(0);
}, 20_000);

it("rejects incomplete ownership and discounts that do not match server pricing", async () => {
  await setItem(owner, "sand", 1);
  await setItem(owner, "slate", 1);
  const common = {
    marketplaceId: "market-a",
    policyRevision: "rev",
    defaultCommissionBps: 3000,
    feeBearer: "platform" as const,
    routing: "payment" as const,
  };
  const marketplace: MarketplaceCheckoutConfig = {
    lockForCheckout: async () => {},
    resolve: async () => ({
      ...common,
      lines: [{ variantId: "sand", sellerId: "seller-a" }],
      discounts: [],
    }),
  };
  const pricing = { request: new Request(origin), marketplace };
  await expect(getCheckoutQuote("tancommerce", "shopper:first", pricing)).rejects.toThrow(
    "Marketplace checkout is unavailable",
  );
  pricing.marketplace.resolve = async () => ({
    ...common,
    lines: [
      { variantId: "sand", sellerId: "seller-a" },
      { variantId: "slate", sellerId: "seller-b" },
    ],
    discounts: [{ id: "unexpected", amount: 1, eligibleLineIds: ["sand"] }],
  });
  await expect(getCheckoutQuote("tancommerce", "shopper:first", pricing)).rejects.toThrow(
    "Marketplace checkout is unavailable",
  );
}, 20_000);
