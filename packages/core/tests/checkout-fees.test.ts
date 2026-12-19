import { randomUUID } from "node:crypto";
import { getAs } from "@tanstack/cms-core/server";
import { expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import { getCheckoutQuote } from "../src/checkout-quote.ts";
import { confirmCheckout } from "../src/checkout-store.ts";
import {
  checkoutEvent,
  context,
  getQuoteVersion,
  op,
  origin,
  owner,
  setAdjustments,
  setItem,
  start,
  stripeFixture,
  webhook,
  webhookSecret,
} from "./checkout-fixture.ts";

const taxableFee = {
  id: "handling",
  name: "Handling charge",
  amount: 100,
  taxable: true,
  taxClass: "",
  taxes: [{ rateId: "vat", amount: 20 }],
  taxAmount: 20,
  grossAmount: 120,
};
const nonTaxableFee = {
  id: "gift-wrap",
  name: "Gift wrap",
  amount: 50,
  taxable: false,
  taxClass: null,
  taxes: [],
  taxAmount: 0,
  grossAmount: 50,
};
const adjustments = {
  shipping: 0,
  discount: 0,
  tax: 250,
  fees: [taxableFee, nonTaxableFee],
  taxBreakdown: {
    priceBasis: "exclusive" as const,
    lines: [
      {
        variantId: "sand",
        taxClass: "",
        amount: 2300,
        netAmount: 2300,
        taxes: [{ rateId: "vat", amount: 230 }],
        taxAmount: 230,
        grossAmount: 2530,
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
    taxAmount: 250,
  },
};

it("prices trusted taxable and non-taxable fees and validates their tax breakdown", async () => {
  await setItem(owner, "sand", 1);
  const quote = await getCheckoutQuote("tancommerce", "shopper:first", {
    request: new Request(origin),
    resolveAdjustments: async () => adjustments,
  });

  expect(quote.adjustments.fees).toEqual([taxableFee, nonTaxableFee]);
  expect(quote.adjustments.tax).toBe(250);
  expect(quote.payableAmount).toBe(2700);
});

it("includes fee gross amounts once when catalog prices already include tax", async () => {
  await setItem(owner, "sand", 1);
  const inclusiveAdjustments = {
    ...adjustments,
    tax: 229,
    taxBreakdown: {
      ...adjustments.taxBreakdown,
      priceBasis: "inclusive" as const,
      lines: [
        {
          variantId: "sand",
          taxClass: "",
          amount: 2300,
          netAmount: 2091,
          taxes: [{ rateId: "vat", amount: 209 }],
          taxAmount: 209,
          grossAmount: 2300,
        },
      ],
      taxAmount: 229,
    },
  };
  const quote = await getCheckoutQuote("tancommerce", "shopper:first", {
    request: new Request(origin),
    resolveAdjustments: async () => inclusiveAdjustments,
  });

  expect(quote.adjustments.tax).toBe(229);
  expect(quote.payableAmount).toBe(2470);
});

it.each([
  {
    name: "duplicate fee identities",
    fees: [taxableFee, { ...nonTaxableFee, id: taxableFee.id }],
    tax: 250,
  },
  {
    name: "a non-taxable fee with tax",
    fees: [
      { ...nonTaxableFee, taxAmount: 1, grossAmount: 51, taxes: [{ rateId: "vat", amount: 1 }] },
    ],
    tax: 251,
  },
  {
    name: "a negative fee amount",
    fees: [{ ...nonTaxableFee, amount: -1, grossAmount: -1 }],
    tax: 250,
  },
  {
    name: "fee tax greater than the checkout tax total",
    fees: [taxableFee],
    tax: 19,
  },
  {
    name: "an overflowing aggregate fee total",
    fees: [
      {
        ...nonTaxableFee,
        id: "first",
        amount: Number.MAX_SAFE_INTEGER,
        grossAmount: Number.MAX_SAFE_INTEGER,
      },
      {
        ...nonTaxableFee,
        id: "second",
        amount: Number.MAX_SAFE_INTEGER,
        grossAmount: Number.MAX_SAFE_INTEGER,
      },
    ],
    tax: 0,
  },
])("fails closed for $name", async ({ fees, tax }) => {
  await setItem(owner, "sand", 1);
  await expect(
    getCheckoutQuote("tancommerce", "shopper:first", {
      request: new Request(origin),
      resolveAdjustments: async () => ({ ...adjustments, fees, tax }),
    }),
  ).rejects.toMatchObject({ details: { reason: "CHECKOUT_FEES_INVALID" } });
});

it("binds fee changes to the quote version before accepting checkout", async () => {
  await setItem(owner, "sand", 1);
  let fee = taxableFee;
  const pricing = {
    request: new Request(origin),
    resolveAdjustments: async () => ({ ...adjustments, fees: [fee] }),
  };
  const firstQuote = await getCheckoutQuote("tancommerce", "shopper:first", pricing);
  fee = { ...taxableFee, amount: 200, grossAmount: 220 };
  const currentQuote = await getCheckoutQuote("tancommerce", "shopper:first", pricing);

  expect(currentQuote.version).not.toBe(firstQuote.version);
  await expect(
    confirmCheckout("tancommerce", "shopper:first", firstQuote.version, randomUUID(), pricing),
  ).rejects.toMatchObject({ details: { reason: "QUOTE_CHANGED" } });
});

it("rejects marketplace fee checkout until seller and platform allocation supports fees", async () => {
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

  await expect(
    getCheckoutQuote("tancommerce", "shopper:first", {
      request: new Request(origin),
      resolveAdjustments: async () => adjustments,
      marketplace: { lockForCheckout: async () => {}, resolve },
    }),
  ).rejects.toMatchObject({ details: { reason: "MARKETPLACE_FEES_UNSUPPORTED" } });
  expect(resolve).not.toHaveBeenCalled();
});

it("keeps client-supplied fee values out and persists trusted fee lines on the paid order", async () => {
  await setItem(owner, "sand", 1);
  setAdjustments(adjustments);
  const quoteVersion = await getQuoteVersion(owner);
  const untrustedFee = { ...taxableFee, amount: 1, grossAmount: 1, taxes: [], taxAmount: 0 };
  const clientAttempt = await op("tancommerceConfirmCheckout", {
    token: owner,
    method: "POST",
    input: {
      quoteVersion,
      requestId: randomUUID(),
      adjustments: { fees: [untrustedFee] },
    },
  });
  expect(clientAttempt.status).toBe(400);

  const attemptResponse = await op("tancommerceConfirmCheckout", {
    token: owner,
    method: "POST",
    input: { quoteVersion, requestId: randomUUID() },
  });
  expect(attemptResponse.status).toBe(200);
  const attempt = z
    .object({
      result: z.object({
        id: z.string(),
        adjustments: z.object({ fees: z.array(z.unknown()) }),
      }),
    })
    .parse(await attemptResponse.json()).result;
  expect(attempt.adjustments.fees).toEqual([taxableFee, nonTaxableFee]);

  vi.stubEnv("STRIPE_WEBHOOK_SECRET", webhookSecret);
  const stripe = stripeFixture();
  expect((await start(owner, attempt.id)).status).toBe(200);
  const [session] = stripe.created.values();
  if (!session) {
    throw new Error("Expected a Stripe checkout session");
  }
  stripe.capture(session);
  expect((await webhook(checkoutEvent("evt_checkoutfee", session))).status).toBe(204);

  const order = await getAs(context, { collection: "order", id: attempt.id });
  expect(order?.doc).toMatchObject({
    amount: 2700,
    pricingSnapshot: {
      payableAmount: 2700,
      adjustments: { fees: [taxableFee, nonTaxableFee] },
    },
  });
});
