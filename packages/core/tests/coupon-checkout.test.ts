import { commitDocument, getAs, listAs, publicContext, saveAs } from "@tanstack/cms-core/server";
import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import { couponCollection } from "../src/collections/index.ts";
import { readReservation } from "../src/checkout-store.ts";
import {
  checkoutEvent,
  confirm,
  confirmShopper,
  context,
  guest,
  getQuoteVersion,
  otherShopper,
  op,
  owner,
  providerVerify,
  resolveAdjustment,
  setAdjustments,
  setItem,
  start,
  stripeFixture,
  webhookSecret,
  webhook,
  writeVariant,
} from "./checkout-fixture.ts";

it("exposes variation coupon targets as native relation fields in a nested group", () => {
  const field = couponCollection.fields.find(({ name }) => name === "variantRestrictions");

  expect(field).toMatchObject({
    type: "group",
    fields: [
      { name: "includedVariantIds", type: "relation", collection: "product_variant", many: true },
      { name: "excludedVariantIds", type: "relation", collection: "product_variant", many: true },
    ],
  });
});

async function createCoupon(
  id: string,
  input: {
    code: string;
    discountType: "percent" | "fixed_product" | "fixed_cart";
    amount: number;
    currency?: string;
    status?: "active" | "disabled";
    startsAt?: string;
    expiresAt?: string;
    includedProductIds?: Array<string>;
    excludedProductIds?: Array<string>;
    variantRestrictions?: {
      includedVariantIds?: Array<string>;
      excludedVariantIds?: Array<string>;
    };
    includedCategoryIds?: Array<string>;
    excludedCategoryIds?: Array<string>;
    includedBrandIds?: Array<string>;
    excludedBrandIds?: Array<string>;
    allowedBillingEmails?: Array<string>;
    minimumSpendAmount?: number;
    maximumSpendAmount?: number;
    usageLimit?: number;
    usageLimitPerUser?: number;
    limitUsageToItems?: number;
    individualUse?: boolean;
    freeShipping?: boolean;
    excludeSaleItems?: boolean;
  },
) {
  const { allowedBillingEmails, ...coupon } = input;
  await commitDocument("coupon", id, {
    status: "active",
    ...coupon,
    ...(allowedBillingEmails
      ? { allowedBillingEmails: allowedBillingEmails.map((email) => ({ email })) }
      : null),
    published: false,
  });
}

function checkoutQuote(token: string) {
  return op("tancommerceGetCheckoutQuote", { token });
}

async function readCouponDiscountQuote() {
  const response = await checkoutQuote(owner);
  expect(response.status).toBe(200);
  return z
    .object({
      result: z.object({
        adjustments: z.object({ discount: z.number() }),
        coupon: z.object({
          lineDiscounts: z.array(z.object({ variantId: z.string(), amount: z.number() })),
        }),
      }),
    })
    .parse(await response.json()).result;
}

async function applyCoupon(code: string) {
  const response = await op("tancommerceApplyCoupon", {
    token: owner,
    method: "POST",
    input: { code },
  });
  expect(response.status).toBe(200);
}

async function removeCoupon() {
  expect(
    (await op("tancommerceRemoveCoupon", { token: owner, method: "POST", input: {} })).status,
  ).toBe(200);
}

it("supports validated free-shipping-only coupons for configured free methods", async () => {
  await writeVariant("sand", { priceCents: 5000, inventory: 10 });
  await commitDocument("shipping_zone", "domestic", {
    name: "Domestic",
    order: 0,
    locations: [{ type: "country", countryCode: "US" }],
    published: false,
  });
  await commitDocument("shipping_method", "free", {
    name: "Free shipping",
    zone: "domestic",
    type: "free",
    enabled: true,
    freeShippingRequirement: "coupon",
    published: false,
  });
  await createCoupon("free-delivery", {
    code: "FREE-DELIVERY",
    discountType: "fixed_cart",
    amount: 0,
    freeShipping: true,
  });
  await setItem(owner, "sand", 1);
  expect(
    (
      await op("tancommerceSetCheckoutDestination", {
        token: owner,
        method: "POST",
        input: { destination: { country: "US" } },
      })
    ).status,
  ).toBe(200);
  expect(await (await checkoutQuote(owner)).json()).toMatchObject({
    result: { shippingMethodRequired: true, shippingMethods: [] },
  });
  expect(
    (
      await op("tancommerceApplyCoupon", {
        token: owner,
        method: "POST",
        input: { code: "FREE-DELIVERY" },
      })
    ).status,
  ).toBe(200);
  const discovered = await checkoutQuote(owner);
  expect(discovered.status).toBe(200);
  expect(await discovered.json()).toMatchObject({
    result: {
      shippingMethods: [{ id: "free", name: "Free shipping", amount: 0, currency: "USD" }],
    },
  });
  expect(JSON.stringify(await (await checkoutQuote(owner)).json())).not.toContain(
    "freeShippingRequirement",
  );
  expect(
    (
      await op("tancommerceSetCheckoutShippingMethod", {
        token: owner,
        method: "POST",
        input: { shippingMethodId: "free" },
      })
    ).status,
  ).toBe(200);
  setAdjustments({ shipping: 0, discount: 0, tax: 0, shippingMethodId: "free" });

  const quoteResponse = await checkoutQuote(owner);
  expect(quoteResponse.status).toBe(200);
  const result = z
    .object({
      result: z.object({
        payableAmount: z.number(),
        adjustments: z.object({ shipping: z.number(), discount: z.number() }),
        coupon: z.object({ freeShipping: z.boolean(), discount: z.number() }),
      }),
    })
    .parse(await quoteResponse.json()).result;
  expect(result).toMatchObject({
    payableAmount: 5000,
    adjustments: { shipping: 0, discount: 0 },
    coupon: { freeShipping: true, discount: 0 },
  });
  expect(resolveAdjustment.mock.calls.at(-1)?.[0].coupon).toMatchObject({
    code: "FREE-DELIVERY",
    freeShipping: true,
    discount: 0,
  });
}, 30_000);

it("discovers minimum free shipping only with a matching server threshold", async () => {
  await writeVariant("sand", { priceCents: 5500, inventory: 10 });
  await commitDocument("shipping_zone", "domestic", {
    name: "Domestic",
    order: 0,
    locations: [{ type: "country", countryCode: "US" }],
    published: false,
  });
  await commitDocument("shipping_method", "minimum-usd", {
    name: "Free over $50",
    zone: "domestic",
    type: "free",
    order: 0,
    freeShippingRequirement: "minimum_amount",
    freeShippingMinimumAmount: 5000,
    freeShippingCurrency: "USD",
    published: false,
  });
  await commitDocument("shipping_method", "minimum-eur", {
    name: "Free over €50",
    zone: "domestic",
    type: "free",
    order: 1,
    freeShippingRequirement: "minimum_amount",
    freeShippingMinimumAmount: 5000,
    freeShippingCurrency: "EUR",
    published: false,
  });
  await commitDocument("shipping_method", "minimum-ignore-discounts", {
    name: "Free over $50 before discounts",
    zone: "domestic",
    type: "free",
    order: 2,
    freeShippingRequirement: "minimum_amount",
    freeShippingMinimumAmount: 5000,
    freeShippingCurrency: "USD",
    freeShippingIgnoreDiscounts: true,
    published: false,
  });
  await setItem(owner, "sand", 1);
  await op("tancommerceSetCheckoutDestination", {
    token: owner,
    method: "POST",
    input: { destination: { country: "US" } },
  });
  setAdjustments({ shipping: 0, discount: 1000, tax: 0 });
  const missingThreshold = await checkoutQuote(owner);
  expect(missingThreshold.status).toBe(200);
  expect(await missingThreshold.json()).toMatchObject({
    result: { shippingMethods: [], unsupportedShippingMethodCount: 0 },
  });

  setAdjustments({
    shipping: 0,
    discount: 1000,
    tax: 0,
    freeShippingThreshold: {
      displayedSubtotal: 5500,
      discountTax: 0,
      pricesIncludeTax: false,
    },
  });
  const afterDiscount = await checkoutQuote(owner);
  expect(await afterDiscount.json()).toMatchObject({
    result: {
      shippingMethods: [
        {
          id: "minimum-ignore-discounts",
          name: "Free over $50 before discounts",
          amount: 0,
          currency: "USD",
        },
      ],
      unsupportedShippingMethodCount: 0,
    },
  });

  setAdjustments({
    shipping: 0,
    discount: 0,
    tax: 0,
    freeShippingThreshold: {
      displayedSubtotal: 5500,
      discountTax: 0,
      pricesIncludeTax: false,
    },
  });
  expect(await (await checkoutQuote(owner)).json()).toMatchObject({
    result: {
      shippingMethods: [
        { id: "minimum-usd", amount: 0, currency: "USD" },
        { id: "minimum-ignore-discounts", amount: 0, currency: "USD" },
      ],
    },
  });
}, 30_000);

it("revalidates a selected flat rate against its saved price and matched destination zone", async () => {
  await writeVariant("sand", { priceCents: 5000, inventory: 10 });
  await commitDocument("shipping_zone", "west", {
    name: "West",
    order: 0,
    locations: [{ type: "region", countryCode: "US", regionCode: "CA" }],
    published: false,
  });
  await commitDocument("shipping_zone", "east", {
    name: "East",
    order: 1,
    locations: [{ type: "region", countryCode: "US", regionCode: "NY" }],
    published: false,
  });
  await commitDocument("shipping_method", "flat", {
    name: "Standard delivery",
    zone: "west",
    type: "flat",
    flatRateAmountMinor: 850,
    flatRateCurrency: "USD",
    enabled: true,
    published: false,
  });
  await setItem(owner, "sand", 1);
  const destination = await op("tancommerceSetCheckoutDestination", {
    token: owner,
    method: "POST",
    input: { destination: { country: "US", region: "CA" } },
  });
  expect(destination.status).toBe(200);
  const selectedMethod = await op("tancommerceSetCheckoutShippingMethod", {
    token: owner,
    method: "POST",
    input: { shippingMethodId: "flat" },
  });
  expect(selectedMethod.status).toBe(200);

  setAdjustments({ shipping: 850, discount: 0, tax: 0, shippingMethodId: "flat" });
  const validQuote = await op("tancommerceGetCheckoutQuote", { token: owner });
  expect(validQuote.status).toBe(200);
  expect(resolveAdjustment.mock.calls.at(-1)?.[0].shippingMethodTaxStatus).toBe("taxable");
  expect(await validQuote.json()).toMatchObject({
    result: { adjustments: { shipping: 850, shippingMethodId: "flat" } },
  });

  await commitDocument("shipping_method", "flat", {
    name: "Standard delivery",
    zone: "west",
    type: "flat",
    flatRateAmountMinor: 850,
    flatRateCurrency: "EUR",
    enabled: true,
    published: false,
  });
  expect((await op("tancommerceGetCheckoutQuote", { token: owner })).status).toBe(409);

  await commitDocument("shipping_method", "flat", {
    name: "Standard delivery",
    zone: "west",
    type: "flat",
    flatRateAmountMinor: 850,
    flatRateCurrency: "USD",
    enabled: true,
    published: false,
  });
  setAdjustments({ shipping: 849, discount: 0, tax: 0, shippingMethodId: "flat" });
  expect((await op("tancommerceGetCheckoutQuote", { token: owner })).status).toBe(409);

  setAdjustments({ shipping: 850, discount: 0, tax: 0, shippingMethodId: "flat" });
  await commitDocument("shipping_method", "flat", {
    name: "Standard delivery",
    zone: "west",
    type: "flat",
    flatRateAmountMinor: 900,
    flatRateCurrency: "USD",
    enabled: true,
    published: false,
  });
  expect((await op("tancommerceGetCheckoutQuote", { token: owner })).status).toBe(409);

  await commitDocument("shipping_method", "flat", {
    name: "Standard delivery",
    zone: "east",
    type: "flat",
    flatRateAmountMinor: 850,
    flatRateCurrency: "USD",
    enabled: true,
    published: false,
  });
  expect((await op("tancommerceGetCheckoutQuote", { token: owner })).status).toBe(409);

  await commitDocument("shipping_method", "flat", {
    name: "Standard delivery",
    zone: "west",
    type: "flat",
    flatRateAmountMinor: 850,
    flatRateCurrency: "USD",
    enabled: false,
    published: false,
  });
  expect((await op("tancommerceGetCheckoutQuote", { token: owner })).status).toBe(409);
}, 30_000);

it("passes saved shipping tax status to the trusted resolver and rejects tax on a none method", async () => {
  await writeVariant("sand", { priceCents: 5000, inventory: 10 });
  await commitDocument("shipping_zone", "west", {
    name: "West",
    order: 0,
    locations: [{ type: "region", countryCode: "US", regionCode: "CA" }],
    published: false,
  });
  await commitDocument("shipping_method", "tax-free-flat", {
    name: "Tax-free delivery",
    zone: "west",
    type: "flat",
    flatRateAmountMinor: 850,
    flatRateCurrency: "USD",
    taxStatus: "none",
    enabled: true,
    published: false,
  });
  await setItem(owner, "sand", 1);
  expect(
    (
      await op("tancommerceSetCheckoutDestination", {
        token: owner,
        method: "POST",
        input: { destination: { country: "US", region: "CA" } },
      })
    ).status,
  ).toBe(200);
  const selectedMethod = await op("tancommerceSetCheckoutShippingMethod", {
    token: owner,
    method: "POST",
    input: { shippingMethodId: "tax-free-flat" },
  });
  expect(selectedMethod.status).toBe(200);

  const untaxedShipping = {
    taxClass: null,
    amount: 850,
    netAmount: 850,
    taxes: [],
    taxAmount: 0,
    grossAmount: 850,
  };
  setAdjustments({
    shipping: 850,
    discount: 0,
    tax: 100,
    shippingMethodId: "tax-free-flat",
    taxBreakdown: {
      lines: [
        {
          variantId: "sand",
          taxClass: "",
          amount: 5000,
          netAmount: 5000,
          taxes: [{ rateId: "standard-us", amount: 100 }],
          taxAmount: 100,
          grossAmount: 5100,
        },
      ],
      shipping: untaxedShipping,
      taxAmount: 100,
    },
  });
  expect((await op("tancommerceGetCheckoutQuote", { token: owner })).status).toBe(200);
  expect(resolveAdjustment.mock.calls.at(-1)?.[0]).toMatchObject({
    shippingMethodId: "tax-free-flat",
    shippingMethodTaxStatus: "none",
  });

  setAdjustments({
    shipping: 850,
    discount: 0,
    tax: 150,
    shippingMethodId: "tax-free-flat",
    taxBreakdown: {
      lines: [
        {
          variantId: "sand",
          taxClass: "",
          amount: 5000,
          netAmount: 5000,
          taxes: [{ rateId: "standard-us", amount: 100 }],
          taxAmount: 100,
          grossAmount: 5100,
        },
      ],
      shipping: {
        taxClass: "",
        amount: 850,
        netAmount: 850,
        taxes: [{ rateId: "standard-us", amount: 50 }],
        taxAmount: 50,
        grossAmount: 900,
      },
      taxAmount: 150,
    },
  });
  expect(await (await op("tancommerceGetCheckoutQuote", { token: owner })).json()).toMatchObject({
    error: { details: { reason: "SHIPPING_METHOD_TAX_INVALID" } },
  });

  setAdjustments({
    shipping: 850,
    discount: 0,
    tax: 100,
    shippingMethodId: "tax-free-flat",
  });
  expect(await (await op("tancommerceGetCheckoutQuote", { token: owner })).json()).toMatchObject({
    error: { details: { reason: "SHIPPING_METHOD_TAX_INVALID" } },
  });
}, 30_000);

it("rejects unavailable or incorrectly priced free-shipping selections", async () => {
  await writeVariant("sand", { priceCents: 5000, inventory: 10 });
  await commitDocument("shipping_zone", "domestic", {
    name: "Domestic",
    order: 0,
    locations: [{ type: "country", countryCode: "US" }],
    published: false,
  });
  await commitDocument("shipping_method", "free", {
    name: "Free shipping",
    zone: "domestic",
    type: "free",
    enabled: true,
    freeShippingRequirement: "coupon",
    published: false,
  });
  await createCoupon("ordinary", {
    code: "ORDINARY",
    discountType: "percent",
    amount: 1000,
  });
  await setItem(owner, "sand", 1);
  await op("tancommerceSetCheckoutDestination", {
    token: owner,
    method: "POST",
    input: { destination: { country: "US" } },
  });
  expect(
    (
      await op("tancommerceApplyCoupon", {
        token: owner,
        method: "POST",
        input: { code: "ORDINARY" },
      })
    ).status,
  ).toBe(200);
  setAdjustments({ shipping: 0, discount: 0, tax: 0 });
  const ordinaryCouponQuote = await op("tancommerceGetCheckoutQuote", { token: owner });
  expect(ordinaryCouponQuote.status).toBe(200);
  expect(await ordinaryCouponQuote.json()).toMatchObject({ result: { shippingMethods: [] } });
  setAdjustments({ shipping: 0, discount: 0, tax: 0, shippingMethodId: "free" });
  expect((await op("tancommerceGetCheckoutQuote", { token: owner })).status).toBe(409);

  await createCoupon("free-delivery", {
    code: "FREE-DELIVERY",
    discountType: "fixed_cart",
    amount: 0,
    freeShipping: true,
  });
  expect(
    (
      await op("tancommerceApplyCoupon", {
        token: owner,
        method: "POST",
        input: { code: "FREE-DELIVERY" },
      })
    ).status,
  ).toBe(200);
  setAdjustments({ shipping: 500, discount: 0, tax: 0, shippingMethodId: "free" });
  expect((await op("tancommerceGetCheckoutQuote", { token: owner })).status).toBe(409);
}, 30_000);

it("revalidates free-shipping minimums against trusted discounted totals", async () => {
  await writeVariant("sand", { priceCents: 5500, inventory: 10 });
  await commitDocument("shipping_zone", "domestic", {
    name: "Domestic",
    order: 0,
    published: false,
  });
  await commitDocument("shipping_method", "free", {
    name: "Free shipping",
    zone: "domestic",
    type: "free",
    enabled: true,
    freeShippingRequirement: "minimum_amount",
    freeShippingMinimumAmount: 5000,
    freeShippingCurrency: "USD",
    freeShippingIgnoreDiscounts: false,
    published: false,
  });
  await setItem(owner, "sand", 1);
  setAdjustments({ shipping: 0, discount: 1000, tax: 0, shippingMethodId: "free" });
  expect((await op("tancommerceGetCheckoutQuote", { token: owner })).status).toBe(409);

  setAdjustments({
    shipping: 0,
    discount: 1000,
    tax: 0,
    shippingMethodId: "free",
    freeShippingThreshold: {
      displayedSubtotal: 5500,
      discountTax: 0,
      pricesIncludeTax: false,
    },
  });
  expect((await op("tancommerceGetCheckoutQuote", { token: owner })).status).toBe(409);

  await commitDocument("shipping_method", "free", {
    name: "Free shipping",
    zone: "domestic",
    type: "free",
    enabled: true,
    freeShippingRequirement: "minimum_amount",
    freeShippingMinimumAmount: 5000,
    freeShippingCurrency: "USD",
    freeShippingIgnoreDiscounts: true,
    published: false,
  });
  const beforeDiscountQuote = await op("tancommerceGetCheckoutQuote", { token: owner });
  expect(beforeDiscountQuote.status).toBe(200);
  expect(
    z
      .object({ result: z.object({ payableAmount: z.number() }) })
      .parse(await beforeDiscountQuote.json()).result.payableAmount,
  ).toBe(4500);
}, 30_000);

it("invalidates a reviewed free-shipping quote when its method rule changes", async () => {
  await writeVariant("sand", { priceCents: 5500, inventory: 10 });
  await commitDocument("shipping_zone", "domestic", {
    name: "Domestic",
    order: 0,
    published: false,
  });
  const method = {
    name: "Free shipping",
    zone: "domestic",
    type: "free",
    enabled: true,
    freeShippingRequirement: "minimum_amount",
    freeShippingMinimumAmount: 5000,
    freeShippingCurrency: "USD",
    freeShippingIgnoreDiscounts: false,
    published: false,
  };
  await commitDocument("shipping_method", "free", method);
  await setItem(owner, "sand", 1);
  setAdjustments({
    shipping: 0,
    discount: 0,
    tax: 0,
    shippingMethodId: "free",
    freeShippingThreshold: {
      displayedSubtotal: 5500,
      discountTax: 0,
      pricesIncludeTax: false,
    },
  });
  const reviewedVersion = await getQuoteVersion(owner);

  await commitDocument("shipping_method", "free", {
    ...method,
    freeShippingMinimumAmount: 5200,
  });

  const stale = await confirm(owner, reviewedVersion, randomUUID());
  expect(stale.status).toBe(409);
  expect(
    z
      .object({ error: z.object({ details: z.object({ reason: z.string() }).optional() }) })
      .parse(await stale.json()).error.details,
  ).toMatchObject({ reason: "QUOTE_CHANGED" });
}, 30_000);

it("applies a private percentage coupon from server-owned rules to the reviewed quote", async () => {
  await createCoupon("summer", {
    code: " save10 ",
    discountType: "percent",
    amount: 1000,
  });
  expect((await setItem(owner, "sand", 1)).status).toBe(200);
  expect((await setItem(owner, "slate", 1)).status).toBe(200);

  const applied = await op("tancommerceApplyCoupon", {
    token: owner,
    method: "POST",
    input: { code: " save10 " },
  });
  expect(applied.status).toBe(200);
  expect(await applied.json()).toMatchObject({
    result: { couponCode: "SAVE10" },
  });

  const quoteResponse = await op("tancommerceGetCheckoutQuote", { token: owner });
  expect(quoteResponse.status).toBe(200);
  const quote = z
    .object({
      result: z.object({
        subtotal: z.number(),
        payableAmount: z.number(),
        adjustments: z.object({ shipping: z.number(), discount: z.number(), tax: z.number() }),
        coupon: z.object({
          code: z.string(),
          discountType: z.enum(["percent", "fixed_product", "fixed_cart"]),
          discount: z.number(),
          lineDiscounts: z.array(z.object({ variantId: z.string(), amount: z.number() })),
        }),
      }),
    })
    .parse(await quoteResponse.json()).result;
  expect(quote).toMatchObject({
    subtotal: 4600,
    adjustments: { shipping: 0, discount: 460, tax: 0 },
    payableAmount: 4140,
    coupon: {
      code: "SAVE10",
      discountType: "percent",
      discount: 460,
      lineDiscounts: [
        { variantId: "sand", amount: 230 },
        { variantId: "slate", amount: 230 },
      ],
    },
  });

  const publicCoupons = await listAs(publicContext(), { collection: "coupon", populate: false });
  expect(publicCoupons.items).toEqual([]);
  expect(await getAs(publicContext(), { collection: "coupon", id: "summer" })).toBeNull();
  const otherCart = z
    .object({ result: z.record(z.string(), z.unknown()) })
    .parse(await (await op("tancommerceGetCart", { token: otherShopper })).json());
  expect(otherCart.result).not.toHaveProperty("couponCode");
}, 30_000);

it("defaults sale-item exclusion off for legacy coupons and applies discounts to the active sale price", async () => {
  await writeVariant("sale-item", {
    priceCents: 3000,
    salePriceEnabled: true,
    salePriceCents: "2000",
    inventory: 10,
  });
  await setItem(owner, "sale-item", 1);
  await createCoupon("legacy-sale-coupon", {
    code: "LEGACY-SALE",
    discountType: "percent",
    amount: 1000,
  });

  await applyCoupon("LEGACY-SALE");
  const quote = await readCouponDiscountQuote();
  expect(quote.adjustments.discount).toBe(200);
  expect(quote.coupon.lineDiscounts).toEqual([{ variantId: "sale-item", amount: 200 }]);
}, 30_000);

it("rejects every coupon type when any server-priced cart line is on sale", async () => {
  await writeVariant("sale-item", {
    priceCents: 3000,
    salePriceEnabled: true,
    salePriceCents: "2000",
    inventory: 10,
  });
  await writeVariant("regular-item", { priceCents: 1500, inventory: 10 });
  await setItem(owner, "sale-item", 1);
  await setItem(owner, "regular-item", 1);

  const couponTypes = [
    { id: "sale-percent", discountType: "percent" as const, amount: 1000 },
    {
      id: "sale-fixed-product",
      discountType: "fixed_product" as const,
      amount: 100,
      currency: "USD",
    },
    {
      id: "sale-fixed-cart",
      discountType: "fixed_cart" as const,
      amount: 100,
      currency: "USD",
    },
  ];

  for (const { id, ...rule } of couponTypes) {
    const code = id.toUpperCase();
    await createCoupon(id, { code, ...rule, excludeSaleItems: true });
    const response = await op("tancommerceApplyCoupon", {
      token: owner,
      method: "POST",
      input: { code },
    });
    expect(response.status).toBe(409);
    expect(
      z.object({ error: z.object({ message: z.string() }) }).parse(await response.json()).error
        .message,
    ).toBe("This coupon could not be applied to your cart.");
    expect(await (await op("tancommerceGetCart", { token: owner })).json()).not.toMatchObject({
      result: { couponCode: code },
    });
  }

  const forgedSaleStatus = await op("tancommerceApplyCoupon", {
    token: owner,
    method: "POST",
    input: { code: "SALE-PERCENT", onSale: false },
  });
  expect(forgedSaleStatus.status).toBe(400);
  await setItem(owner, "regular-item", 0);
  const allSaleItems = await op("tancommerceApplyCoupon", {
    token: owner,
    method: "POST",
    input: { code: "SALE-PERCENT" },
  });
  expect(allSaleItems.status).toBe(409);
  expect((await checkoutQuote(owner)).status).toBe(200);
}, 30_000);

it("rechecks sale-item coupon eligibility when a scheduled sale begins before checkout", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-17T23:59:59.999Z"));
  await writeVariant("scheduled-sale-item", {
    priceCents: 3000,
    salePriceEnabled: true,
    salePriceCents: "2000",
    saleStartsOn: "2026-12-18",
    saleEndsOn: "2026-12-18",
    inventory: 10,
  });
  await setItem(owner, "scheduled-sale-item", 1);
  await createCoupon("scheduled-sale-exclusion", {
    code: "NO-SCHEDULED-SALE",
    discountType: "percent",
    amount: 1000,
    excludeSaleItems: true,
  });
  await applyCoupon("NO-SCHEDULED-SALE");
  const reviewedVersion = await getQuoteVersion(owner);

  vi.setSystemTime(new Date("2026-12-18T00:00:00.000Z"));
  const staleConfirmation = await confirm(owner, reviewedVersion, randomUUID());
  expect(staleConfirmation.status).toBe(409);
  expect((await checkoutQuote(owner)).status).toBe(409);

  vi.setSystemTime(new Date("2026-12-19T00:00:00.000Z"));
  const endedSaleQuote = await checkoutQuote(owner);
  expect(endedSaleQuote.status).toBe(200);
  expect(await endedSaleQuote.json()).toMatchObject({
    result: { adjustments: { discount: 300 } },
  });
}, 30_000);

it("applies WooCommerce brand inclusion and exclusion to eligible product lines", async () => {
  await commitDocument("product_brand", "brand-a", {
    name: "Brand A",
    slug: "brand-a",
    published: true,
  });
  await commitDocument("product_brand", "brand-b", {
    name: "Brand B",
    slug: "brand-b",
    published: true,
  });
  await commitDocument("product", "mug", {
    title: "Mug",
    brands: ["brand-a"],
    published: true,
  });
  await commitDocument("product", "plate", {
    title: "Plate",
    brands: ["brand-b"],
    published: true,
  });
  await writeVariant("brand-a-variant", { product: "mug", priceCents: 5000, inventory: 10 });
  await writeVariant("brand-b-variant", { product: "plate", priceCents: 2000, inventory: 10 });
  await setItem(owner, "brand-a-variant", 1);
  await setItem(owner, "brand-b-variant", 1);
  await createCoupon("brand-line-coupon", {
    code: "BRAND-LINE",
    discountType: "percent",
    amount: 1000,
    includedBrandIds: ["brand-a"],
    excludedBrandIds: ["brand-b"],
  });

  const publicProduct = await getAs(publicContext(), {
    collection: "product",
    id: "mug",
    populate: false,
  });
  expect(publicProduct?.doc).not.toHaveProperty("brands");
  expect(
    await listAs(publicContext(), { collection: "product_brand", populate: false }),
  ).toMatchObject({
    items: [expect.objectContaining({ id: "brand-a" }), expect.objectContaining({ id: "brand-b" })],
  });
  expect(await listAs(publicContext(), { collection: "coupon", populate: false })).toMatchObject({
    items: [],
  });

  await applyCoupon("BRAND-LINE");
  const quote = await readCouponDiscountQuote();
  expect(quote.adjustments.discount).toBe(500);
  expect(quote.coupon.lineDiscounts).toEqual([
    { variantId: "brand-a-variant", amount: 500 },
    { variantId: "brand-b-variant", amount: 0 },
  ]);
}, 30_000);

it("rejects excluded-brand fixed-cart and all-excluded product coupons", async () => {
  await commitDocument("product_brand", "brand-a", {
    name: "Brand A",
    slug: "brand-a",
    published: true,
  });
  await commitDocument("product_brand", "brand-b", {
    name: "Brand B",
    slug: "brand-b",
    published: true,
  });
  await commitDocument("product", "mug", {
    title: "Mug",
    brands: ["brand-a"],
    published: true,
  });
  await commitDocument("product", "plate", {
    title: "Plate",
    brands: ["brand-b"],
    published: true,
  });
  await writeVariant("brand-a-variant", { product: "mug", priceCents: 5000, inventory: 10 });
  await writeVariant("brand-b-variant", { product: "plate", priceCents: 2000, inventory: 10 });
  await setItem(owner, "brand-a-variant", 1);
  await setItem(owner, "brand-b-variant", 1);
  await createCoupon("brand-fixed-cart", {
    code: "BRAND-FIXED-CART",
    discountType: "fixed_cart",
    amount: 500,
    currency: "USD",
    excludedBrandIds: ["brand-b"],
  });
  const fixedCart = await op("tancommerceApplyCoupon", {
    token: owner,
    method: "POST",
    input: { code: "BRAND-FIXED-CART" },
  });
  expect(fixedCart.status).toBe(409);
  expect(await (await checkoutQuote(owner)).json()).not.toMatchObject({
    result: { coupon: { code: "BRAND-FIXED-CART" } },
  });

  await setItem(owner, "brand-a-variant", 0);
  await createCoupon("brand-all-excluded", {
    code: "BRAND-ALL-EXCLUDED",
    discountType: "percent",
    amount: 1000,
    excludedBrandIds: ["brand-b"],
  });
  const allExcluded = await op("tancommerceApplyCoupon", {
    token: owner,
    method: "POST",
    input: { code: "BRAND-ALL-EXCLUDED" },
  });
  expect(allExcluded.status).toBe(409);
}, 30_000);

it("validates included brands before distributing a fixed-cart coupon across all cart lines", async () => {
  await commitDocument("product_brand", "brand-a", {
    name: "Brand A",
    slug: "brand-a",
    published: true,
  });
  await commitDocument("product_brand", "brand-b", {
    name: "Brand B",
    slug: "brand-b",
    published: true,
  });
  await commitDocument("product", "mug", {
    title: "Mug",
    brands: ["brand-a"],
    published: true,
  });
  await commitDocument("product", "plate", {
    title: "Plate",
    brands: ["brand-b"],
    published: true,
  });
  await writeVariant("brand-a-variant", { product: "mug", priceCents: 5000, inventory: 10 });
  await writeVariant("brand-b-variant", { product: "plate", priceCents: 2000, inventory: 10 });
  await setItem(owner, "brand-a-variant", 1);
  await setItem(owner, "brand-b-variant", 1);
  await createCoupon("brand-fixed-cart-inclusion", {
    code: "BRAND-FIXED-CART-INCLUSION",
    discountType: "fixed_cart",
    amount: 700,
    currency: "USD",
    includedBrandIds: ["brand-a"],
  });

  await applyCoupon("BRAND-FIXED-CART-INCLUSION");
  const quote = await readCouponDiscountQuote();
  expect(quote.adjustments.discount).toBe(700);
  expect(quote.coupon.lineDiscounts).toEqual([
    { variantId: "brand-a-variant", amount: 350 },
    { variantId: "brand-b-variant", amount: 350 },
  ]);
}, 30_000);

it("invalidates a reviewed quote after product brand eligibility changes", async () => {
  await commitDocument("product_brand", "brand-a", {
    name: "Brand A",
    slug: "brand-a",
    published: true,
  });
  await commitDocument("product_brand", "brand-c", {
    name: "Brand C",
    slug: "brand-c",
    published: true,
  });
  await commitDocument("product", "mug", {
    title: "Mug",
    brands: ["brand-a"],
    published: true,
  });
  await writeVariant("brand-reviewed-variant", {
    product: "mug",
    priceCents: 5000,
    inventory: 10,
  });
  await setItem(owner, "brand-reviewed-variant", 1);
  await createCoupon("brand-reviewed-coupon", {
    code: "BRAND-REVIEWED",
    discountType: "percent",
    amount: 1000,
    includedBrandIds: ["brand-a", "brand-c"],
  });
  await applyCoupon("BRAND-REVIEWED");
  const reviewedVersion = await getQuoteVersion(owner);

  await commitDocument("product", "mug", {
    title: "Mug",
    brands: ["brand-c"],
    published: true,
  });
  const staleConfirmation = await confirm(owner, reviewedVersion, randomUUID());
  expect(staleConfirmation.status).toBe(409);
  expect((await checkoutQuote(owner)).status).toBe(200);
}, 30_000);

it("distributes percentage rounding remainder in WooCommerce cart-item order", async () => {
  for (const id of ["cent-a", "cent-b", "cent-c", "cent-d"]) {
    await writeVariant(id, { priceCents: 1, inventory: 10 });
    expect((await setItem(owner, id, 1)).status).toBe(200);
  }
  await createCoupon("half-off-cent-lines", {
    code: "HALF-CENT-LINES",
    discountType: "percent",
    amount: 5000,
  });
  await applyCoupon("HALF-CENT-LINES");

  const quote = await readCouponDiscountQuote();
  expect(quote.adjustments.discount).toBe(2);
  expect(quote.coupon.lineDiscounts).toEqual([
    { variantId: "cent-a", amount: 1 },
    { variantId: "cent-b", amount: 1 },
    { variantId: "cent-c", amount: 0 },
    { variantId: "cent-d", amount: 0 },
  ]);
}, 30_000);

it("rounds percentage half ties down before allocating line remainders", async () => {
  for (const id of ["half-a", "half-b", "half-c"]) {
    await writeVariant(id, { priceCents: 1, inventory: 10 });
    expect((await setItem(owner, id, 1)).status).toBe(200);
  }
  await createCoupon("half-tie", {
    code: "HALF-TIE",
    discountType: "percent",
    amount: 5000,
  });
  await applyCoupon("HALF-TIE");

  const quote = await readCouponDiscountQuote();
  expect(quote.adjustments.discount).toBe(1);
  expect(quote.coupon.lineDiscounts).toEqual([
    { variantId: "half-a", amount: 1 },
    { variantId: "half-b", amount: 0 },
    { variantId: "half-c", amount: 0 },
  ]);
}, 30_000);

it("allocates a percentage remainder across units in one quantity line", async () => {
  await writeVariant("cent-triple", { priceCents: 1, inventory: 10 });
  expect((await setItem(owner, "cent-triple", 3)).status).toBe(200);
  await createCoupon("sixty-percent-cent-triple", {
    code: "SIXTY-PERCENT-CENT-TRIPLE",
    discountType: "percent",
    amount: 6000,
  });
  await applyCoupon("SIXTY-PERCENT-CENT-TRIPLE");

  const quote = await readCouponDiscountQuote();
  expect(quote.adjustments.discount).toBe(2);
  expect(quote.coupon.lineDiscounts).toEqual([{ variantId: "cent-triple", amount: 2 }]);
}, 30_000);

it("rounds sequential percentage coupons on the remaining quantity-line value", async () => {
  await commitDocument("store_settings", "coupon-calculation", {
    key: "coupon_calculation",
    valueJson: "sequential",
    published: false,
  });
  await writeVariant("cent-bundle", { priceCents: 3, inventory: 10 });
  await setItem(owner, "cent-bundle", 3);
  await createCoupon("one-cent-product", {
    code: "ONE-CENT-PRODUCT",
    discountType: "fixed_product",
    amount: 1,
    currency: "USD",
    limitUsageToItems: 1,
  });
  await createCoupon("sequential-half", {
    code: "SEQUENTIAL-HALF",
    discountType: "percent",
    amount: 5000,
    limitUsageToItems: 2,
  });
  await applyCoupon("ONE-CENT-PRODUCT");
  await applyCoupon("SEQUENTIAL-HALF");

  const response = await checkoutQuote(owner);
  expect(response.status).toBe(200);
  const quote = z
    .object({
      result: z.object({
        adjustments: z.object({ discount: z.number() }),
        coupons: z.array(
          z.object({
            code: z.string(),
            discount: z.number(),
            lineDiscounts: z.array(z.object({ variantId: z.string(), amount: z.number() })),
          }),
        ),
      }),
    })
    .parse(await response.json()).result;
  expect(quote.adjustments.discount).toBe(4);
  expect(quote.coupons).toMatchObject([
    {
      code: "ONE-CENT-PRODUCT",
      discount: 1,
      lineDiscounts: [{ variantId: "cent-bundle", amount: 1 }],
    },
    {
      code: "SEQUENTIAL-HALF",
      discount: 3,
      lineDiscounts: [{ variantId: "cent-bundle", amount: 3 }],
    },
  ]);
}, 30_000);

it("normalizes coupon codes before uniqueness checks and rejects client price fields", async () => {
  await createCoupon("normalized", {
    code: " ｓｕｍｍｅｒ ",
    discountType: "percent",
    amount: 1000,
  });
  await expect(
    createCoupon("duplicate-normalized", {
      code: "SUMMER",
      discountType: "percent",
      amount: 1000,
    }),
  ).rejects.toThrow();
  await setItem(owner, "sand", 1);
  const response = await op("tancommerceApplyCoupon", {
    token: owner,
    method: "POST",
    input: { code: " summer ", amount: 1 },
  });
  expect(response.status).toBe(400);
});

it("activates a scheduled coupon at its saved start and rejects a reviewed quote after rescheduling", async () => {
  const startsAt = Math.floor(Date.now() / 1000) * 1000 + 123;
  const clock = vi.spyOn(Date, "now").mockReturnValue(startsAt - 1);
  const coupon = {
    code: "SCHEDULED",
    discountType: "percent" as const,
    amount: 1000,
    startsAt: new Date(startsAt).toISOString(),
    expiresAt: new Date(startsAt + 120_000).toISOString(),
  };
  try {
    await writeVariant("sand", { priceCents: 2300, inventory: 10 });
    await setItem(owner, "sand", 1);
    await expect(
      createCoupon("inverted-schedule", {
        ...coupon,
        code: "INVERTED-SCHEDULE",
        startsAt: new Date(startsAt + 180_000).toISOString(),
      }),
    ).rejects.toThrow(/Coupon start must be at or before expiry|validation/i);
    await createCoupon("scheduled", coupon);
    const early = await op("tancommerceApplyCoupon", {
      token: owner,
      method: "POST",
      input: { code: coupon.code },
    });
    expect(early.status).toBe(409);
    expect(await (await checkoutQuote(owner)).json()).toMatchObject({
      result: { adjustments: { discount: 0 } },
    });

    clock.mockReturnValue(startsAt);
    await applyCoupon(coupon.code);
    expect((await readCouponDiscountQuote()).adjustments.discount).toBe(230);
    const version = await getQuoteVersion(owner);

    const saved = await getAs(context, { collection: "coupon", id: "scheduled" });
    if (!saved) {
      throw new Error("Scheduled coupon fixture is missing.");
    }
    await commitDocument(
      "coupon",
      "scheduled",
      {
        ...saved.doc,
        startsAt: new Date(startsAt + 60_000).toISOString(),
      },
      { ctx: context, expectedRevision: z.int().positive().parse(saved.doc._revision) },
    );
    const requestId = crypto.randomUUID();
    const confirmation = await confirm(owner, version, requestId);
    expect(confirmation.status).toBe(409);
    expect(await confirmation.text()).toContain("This coupon could not be applied to your cart.");
    expect(await getAs(context, { collection: "checkout_attempt", id: requestId })).toBeNull();
  } finally {
    clock.mockRestore();
  }
}, 30_000);

it("matches WooCommerce fixed-product and fixed-cart allocation examples", async () => {
  await writeVariant("sand", { priceCents: 2000, inventory: 10 });
  await writeVariant("slate", { priceCents: 6000, inventory: 10 });
  await writeVariant("third", { priceCents: 10_000, inventory: 10 });
  await setItem(owner, "sand", 3);
  await createCoupon("per-item", {
    code: "FIXED-ITEM",
    discountType: "fixed_product",
    amount: 1000,
    currency: "USD",
  });

  expect(
    (
      await op("tancommerceApplyCoupon", {
        token: owner,
        method: "POST",
        input: { code: "FIXED-ITEM" },
      })
    ).status,
  ).toBe(200);
  let quote = z
    .object({
      result: z.object({
        adjustments: z.object({ discount: z.number() }),
        coupon: z.object({
          lineDiscounts: z.array(z.object({ variantId: z.string(), amount: z.number() })),
        }),
      }),
    })
    .parse(await (await op("tancommerceGetCheckoutQuote", { token: owner })).json()).result;
  expect(quote.adjustments.discount).toBe(3000);
  expect(quote.coupon.lineDiscounts).toEqual([{ variantId: "sand", amount: 3000 }]);

  const removed = await op("tancommerceRemoveCoupon", { token: owner, method: "POST", input: {} });
  expect(removed.status).toBe(200);
  await setItem(owner, "sand", 1);
  await setItem(owner, "slate", 1);
  await setItem(owner, "third", 1);
  await createCoupon("fixed-cart", {
    code: "CART-10",
    discountType: "fixed_cart",
    amount: 1000,
    currency: "USD",
  });
  const cartCoupon = await op("tancommerceApplyCoupon", {
    token: owner,
    method: "POST",
    input: { code: "CART-10" },
  });
  expect(cartCoupon.status).toBe(200);
  quote = z
    .object({
      result: z.object({
        adjustments: z.object({ discount: z.number() }),
        coupon: z.object({
          lineDiscounts: z.array(z.object({ variantId: z.string(), amount: z.number() })),
        }),
      }),
    })
    .parse(await (await op("tancommerceGetCheckoutQuote", { token: owner })).json()).result;
  expect(quote.adjustments.discount).toBe(1000);
  expect(quote.coupon.lineDiscounts).toEqual([
    { variantId: "sand", amount: 333 },
    { variantId: "slate", amount: 333 },
    { variantId: "third", amount: 334 },
  ]);

  await op("tancommerceRemoveCoupon", { token: owner, method: "POST", input: {} });
  await writeVariant("sand", { priceCents: 100, inventory: 10 });
  await writeVariant("slate", { priceCents: 1000, inventory: 10 });
  await writeVariant("third", { priceCents: 1000, inventory: 10 });
  await createCoupon("fixed-cart-capped", {
    code: "CART-CAPPED",
    discountType: "fixed_cart",
    amount: 1000,
    currency: "USD",
  });
  expect(
    (
      await op("tancommerceApplyCoupon", {
        token: owner,
        method: "POST",
        input: { code: "CART-CAPPED" },
      })
    ).status,
  ).toBe(200);
  quote = z
    .object({
      result: z.object({
        adjustments: z.object({ discount: z.number() }),
        coupon: z.object({
          lineDiscounts: z.array(z.object({ variantId: z.string(), amount: z.number() })),
        }),
      }),
    })
    .parse(await (await op("tancommerceGetCheckoutQuote", { token: owner })).json()).result;
  expect(quote.adjustments.discount).toBe(1000);
  expect(quote.coupon.lineDiscounts).toEqual([
    { variantId: "sand", amount: 100 },
    { variantId: "slate", amount: 450 },
    { variantId: "third", amount: 450 },
  ]);
}, 30_000);

it("applies a fixed-product coupon only to included products", async () => {
  await commitDocument("product", "mug", { title: "Mug", published: true });
  await commitDocument("product", "plate", { title: "Plate", published: true });
  await writeVariant("mug-line", { product: "mug", priceCents: 2000, inventory: 10 });
  await writeVariant("plate-line", { product: "plate", priceCents: 3000, inventory: 10 });
  await setItem(owner, "mug-line", 3);
  await setItem(owner, "plate-line", 1);
  await createCoupon("fixed-product-inclusion", {
    code: "MUG-FIXED-10",
    discountType: "fixed_product",
    amount: 1000,
    currency: "USD",
    includedProductIds: ["mug"],
  });

  await applyCoupon("MUG-FIXED-10");
  const quote = await readCouponDiscountQuote();
  expect(quote.adjustments.discount).toBe(3000);
  expect(quote.coupon.lineDiscounts).toEqual([
    { variantId: "mug-line", amount: 3000 },
    { variantId: "plate-line", amount: 0 },
  ]);
}, 30_000);

it("limits percentage and fixed-product coupons to X eligible items, while fixed-cart ignores the item limit", async () => {
  await writeVariant("sand", { priceCents: 1000, inventory: 10 });
  await writeVariant("slate", { priceCents: 2000, inventory: 10 });
  await setItem(owner, "sand", 1);
  await setItem(owner, "slate", 3);

  await createCoupon("limited-percent", {
    code: "LIMIT-PERCENT",
    discountType: "percent",
    amount: 1000,
    limitUsageToItems: 2,
  });
  await applyCoupon("LIMIT-PERCENT");
  let quote = await readCouponDiscountQuote();
  expect(quote.adjustments.discount).toBe(400);
  expect(quote.coupon.lineDiscounts).toEqual([
    { variantId: "sand", amount: 0 },
    { variantId: "slate", amount: 400 },
  ]);
  await removeCoupon();

  await createCoupon("limited-fixed-product", {
    code: "LIMIT-FIXED-PRODUCT",
    discountType: "fixed_product",
    amount: 500,
    currency: "USD",
    limitUsageToItems: 2,
  });
  await applyCoupon("LIMIT-FIXED-PRODUCT");
  quote = await readCouponDiscountQuote();
  expect(quote.adjustments.discount).toBe(1000);
  expect(quote.coupon.lineDiscounts).toEqual([
    { variantId: "sand", amount: 0 },
    { variantId: "slate", amount: 1000 },
  ]);
  await removeCoupon();

  await createCoupon("limited-fixed-cart", {
    code: "LIMIT-FIXED-CART",
    discountType: "fixed_cart",
    amount: 300,
    currency: "USD",
    limitUsageToItems: 1,
  });
  await applyCoupon("LIMIT-FIXED-CART");
  quote = await readCouponDiscountQuote();
  expect(quote.adjustments.discount).toBe(300);
  expect(quote.coupon.lineDiscounts).toEqual([
    { variantId: "sand", amount: 75 },
    { variantId: "slate", amount: 225 },
  ]);
}, 30_000);

it("rejects negative, fractional, and unsafe coupon item limits", async () => {
  for (const [id, limitUsageToItems] of [
    ["negative-item-limit", -1],
    ["fractional-item-limit", 1.5],
    ["unsafe-item-limit", Number.MAX_SAFE_INTEGER + 1],
  ] as const) {
    await expect(
      createCoupon(id, {
        code: id,
        discountType: "percent",
        amount: 1000,
        limitUsageToItems,
      }),
    ).rejects.toThrow();
  }
});

it("matches product and category coupon targets across different cart lines", async () => {
  await commitDocument("product_category", "cups", { name: "Cups", published: true });
  await commitDocument("product_category", "plates", { name: "Plates", published: true });
  await commitDocument("product", "mug", {
    title: "Mug",
    categories: ["cups"],
    published: true,
  });
  await commitDocument("product", "plate", {
    title: "Plate",
    categories: ["plates"],
    published: true,
  });
  await writeVariant("cup-line", { product: "mug", priceCents: 2000, inventory: 10 });
  await writeVariant("plate-line", { product: "plate", priceCents: 3000, inventory: 10 });
  await setItem(owner, "cup-line", 1);
  await setItem(owner, "plate-line", 1);
  await createCoupon("product-category", {
    code: "CUP-AND-PLATE",
    discountType: "percent",
    amount: 1000,
    includedProductIds: ["mug"],
    includedCategoryIds: ["plates"],
  });

  const applied = await op("tancommerceApplyCoupon", {
    token: owner,
    method: "POST",
    input: { code: "CUP-AND-PLATE" },
  });
  expect(applied.status).toBe(200);
  const quote = z
    .object({
      result: z.object({
        adjustments: z.object({ discount: z.number() }),
        coupon: z.object({
          lineDiscounts: z.array(z.object({ variantId: z.string(), amount: z.number() })),
        }),
      }),
    })
    .parse(await (await op("tancommerceGetCheckoutQuote", { token: owner })).json()).result;
  expect(quote.adjustments.discount).toBe(500);
  expect(quote.coupon.lineDiscounts).toEqual([
    { variantId: "cup-line", amount: 200 },
    { variantId: "plate-line", amount: 300 },
  ]);

  await op("tancommerceRemoveCoupon", { token: owner, method: "POST", input: {} });
  await setItem(owner, "plate-line", 0);
  const unmatchedCategory = await op("tancommerceApplyCoupon", {
    token: owner,
    method: "POST",
    input: { code: "CUP-AND-PLATE" },
  });
  expect(unmatchedCategory.status).toBe(409);
  expect(
    z.object({ error: z.object({ message: z.string() }) }).parse(await unmatchedCategory.json())
      .error.message,
  ).toBe("This coupon could not be applied to your cart.");

  await op("tancommerceRemoveCoupon", { token: owner, method: "POST", input: {} });
  await createCoupon("excluded-product", {
    code: "MUG-EXCLUDED",
    discountType: "percent",
    amount: 1000,
    includedProductIds: ["mug"],
    excludedProductIds: ["mug"],
  });
  expect(
    (
      await op("tancommerceApplyCoupon", {
        token: owner,
        method: "POST",
        input: { code: "MUG-EXCLUDED" },
      })
    ).status,
  ).toBe(409);

  await setItem(owner, "plate-line", 1);
  await createCoupon("exclude-one-eligible-another", {
    code: "PLATES-EXCEPT-MUG",
    discountType: "percent",
    amount: 1000,
    includedCategoryIds: ["plates"],
    excludedProductIds: ["mug"],
  });
  expect(
    (
      await op("tancommerceApplyCoupon", {
        token: owner,
        method: "POST",
        input: { code: "PLATES-EXCEPT-MUG" },
      })
    ).status,
  ).toBe(200);
  const excludedQuote = z
    .object({
      result: z.object({
        adjustments: z.object({ discount: z.number() }),
        coupon: z.object({
          lineDiscounts: z.array(z.object({ variantId: z.string(), amount: z.number() })),
        }),
      }),
    })
    .parse(await (await op("tancommerceGetCheckoutQuote", { token: owner })).json()).result;
  expect(excludedQuote.adjustments.discount).toBe(300);
  expect(excludedQuote.coupon.lineDiscounts).toEqual([
    { variantId: "cup-line", amount: 0 },
    { variantId: "plate-line", amount: 300 },
  ]);
}, 30_000);

it("targets coupon product variations independently from their parent and sibling variants", async () => {
  await commitDocument("product", "shirt", { title: "Shirt", published: true });
  await writeVariant("shirt-navy", {
    product: "shirt",
    priceCents: 4000,
    inventory: 10,
  });
  await writeVariant("shirt-sand", {
    product: "shirt",
    priceCents: 3000,
    inventory: 10,
  });
  await setItem(owner, "shirt-navy", 1);
  await setItem(owner, "shirt-sand", 1);

  await createCoupon("variation-inclusion", {
    code: "NAVY-ONLY",
    discountType: "percent",
    amount: 1000,
    variantRestrictions: { includedVariantIds: ["shirt-navy"] },
  });
  await applyCoupon("NAVY-ONLY");
  let quote = await readCouponDiscountQuote();
  expect(quote.adjustments.discount).toBe(400);
  expect(quote.coupon.lineDiscounts).toEqual([
    { variantId: "shirt-navy", amount: 400 },
    { variantId: "shirt-sand", amount: 0 },
  ]);

  await removeCoupon();
  await createCoupon("parent-product-inclusion", {
    code: "ALL-SHIRTS",
    discountType: "percent",
    amount: 1000,
    includedProductIds: ["shirt"],
  });
  await applyCoupon("ALL-SHIRTS");
  quote = await readCouponDiscountQuote();
  expect(quote.adjustments.discount).toBe(700);
  expect(quote.coupon.lineDiscounts).toEqual([
    { variantId: "shirt-navy", amount: 400 },
    { variantId: "shirt-sand", amount: 300 },
  ]);

  await removeCoupon();
  await createCoupon("parent-with-variant-exclusion", {
    code: "SHIRT-EXCEPT-NAVY",
    discountType: "percent",
    amount: 1000,
    includedProductIds: ["shirt"],
    variantRestrictions: { excludedVariantIds: ["shirt-navy"] },
  });
  await applyCoupon("SHIRT-EXCEPT-NAVY");
  quote = await readCouponDiscountQuote();
  expect(quote.adjustments.discount).toBe(300);
  expect(quote.coupon.lineDiscounts).toEqual([
    { variantId: "shirt-navy", amount: 0 },
    { variantId: "shirt-sand", amount: 300 },
  ]);

  const publicCoupons = await listAs(publicContext(), { collection: "coupon", populate: false });
  expect(publicCoupons.items).toEqual([]);
}, 30_000);

it("uses variation targets to validate fixed-cart coupons and reject excluded variants", async () => {
  await commitDocument("product", "shirt", { title: "Shirt", published: true });
  await commitDocument("product", "plate", { title: "Plate", published: true });
  await writeVariant("shirt-navy", {
    product: "shirt",
    priceCents: 4000,
    inventory: 10,
  });
  await writeVariant("shirt-sand", {
    product: "shirt",
    priceCents: 3000,
    inventory: 10,
  });
  await writeVariant("plate-blue", {
    product: "plate",
    priceCents: 2000,
    inventory: 10,
  });
  await setItem(owner, "shirt-navy", 1);
  await setItem(owner, "shirt-sand", 1);
  await setItem(owner, "plate-blue", 1);

  await createCoupon("fixed-cart-variation-inclusion", {
    code: "SAND-QUALIFIES-CART",
    discountType: "fixed_cart",
    amount: 900,
    currency: "USD",
    variantRestrictions: { includedVariantIds: ["shirt-sand"] },
  });
  await applyCoupon("SAND-QUALIFIES-CART");
  const quote = await readCouponDiscountQuote();
  expect(quote.adjustments.discount).toBe(900);
  expect(quote.coupon.lineDiscounts.reduce((total, line) => total + line.amount, 0)).toBe(900);
  expect(quote.coupon.lineDiscounts).toHaveLength(3);

  await removeCoupon();
  await createCoupon("fixed-cart-variation-exclusion", {
    code: "NO-NAVY-CART",
    discountType: "fixed_cart",
    amount: 900,
    currency: "USD",
    variantRestrictions: {
      includedVariantIds: ["shirt-sand"],
      excludedVariantIds: ["shirt-navy"],
    },
  });
  const rejected = await op("tancommerceApplyCoupon", {
    token: owner,
    method: "POST",
    input: { code: "NO-NAVY-CART" },
  });
  expect(rejected.status).toBe(409);
  expect(
    z.object({ error: z.object({ message: z.string() }) }).parse(await rejected.json()).error
      .message,
  ).toBe("This coupon could not be applied to your cart.");
}, 30_000);

it("counts a fully discounted variation when validating a later fixed-cart coupon", async () => {
  await commitDocument("product", "shirt", { title: "Shirt", published: true });
  await commitDocument("product", "plate", { title: "Plate", published: true });
  await writeVariant("shirt-navy", {
    product: "shirt",
    priceCents: 1000,
    inventory: 10,
  });
  await writeVariant("plate-blue", {
    product: "plate",
    priceCents: 3000,
    inventory: 10,
  });
  await setItem(owner, "shirt-navy", 1);
  await setItem(owner, "plate-blue", 1);

  await createCoupon("full-variation-discount", {
    code: "FREE-NAVY",
    discountType: "fixed_product",
    amount: 1000,
    currency: "USD",
    variantRestrictions: { includedVariantIds: ["shirt-navy"] },
  });
  await createCoupon("cart-coupon-targets-free-variation", {
    code: "CART-REQUIRES-NAVY",
    discountType: "fixed_cart",
    amount: 500,
    currency: "USD",
    variantRestrictions: { includedVariantIds: ["shirt-navy"] },
  });
  await applyCoupon("FREE-NAVY");
  await applyCoupon("CART-REQUIRES-NAVY");

  const quote = z
    .object({
      result: z.object({
        adjustments: z.object({ discount: z.number() }),
        coupons: z.array(
          z.object({
            code: z.string(),
            lineDiscounts: z.array(z.object({ variantId: z.string(), amount: z.number() })),
          }),
        ),
      }),
    })
    .parse(await (await checkoutQuote(owner)).json()).result;
  expect(quote.adjustments.discount).toBe(1500);
  expect(quote.coupons).toMatchObject([
    {
      code: "FREE-NAVY",
      lineDiscounts: [
        { variantId: "shirt-navy", amount: 1000 },
        { variantId: "plate-blue", amount: 0 },
      ],
    },
    {
      code: "CART-REQUIRES-NAVY",
      lineDiscounts: [
        { variantId: "shirt-navy", amount: 0 },
        { variantId: "plate-blue", amount: 500 },
      ],
    },
  ]);
}, 30_000);

it("invalidates a reviewed quote when variation coupon targeting changes", async () => {
  await commitDocument("product", "shirt", { title: "Shirt", published: true });
  await writeVariant("shirt-navy", {
    product: "shirt",
    priceCents: 4000,
    inventory: 10,
  });
  await writeVariant("shirt-sand", {
    product: "shirt",
    priceCents: 4000,
    inventory: 10,
  });
  await setItem(owner, "shirt-navy", 1);
  await setItem(owner, "shirt-sand", 1);
  await createCoupon("variation-target-revision", {
    code: "VARIATION-REVISION",
    discountType: "percent",
    amount: 1000,
    variantRestrictions: { includedVariantIds: ["shirt-navy"] },
  });
  await applyCoupon("VARIATION-REVISION");
  const reviewedVersion = await getQuoteVersion(owner);
  await commitDocument("coupon", "variation-target-revision", {
    code: "VARIATION-REVISION",
    status: "active",
    discountType: "percent",
    amount: 1000,
    variantRestrictions: { includedVariantIds: ["shirt-sand"] },
    published: false,
  });

  const stale = await confirm(owner, reviewedVersion, crypto.randomUUID());
  expect(stale.status).toBe(409);
  expect(
    z
      .object({ error: z.object({ details: z.object({ reason: z.string() }).optional() }) })
      .parse(await stale.json()).error.details,
  ).toMatchObject({ reason: "QUOTE_CHANGED" });
}, 30_000);

it("invalidates a reviewed quote when coupon restrictions change without changing its discount", async () => {
  await setItem(owner, "sand", 1);
  await createCoupon("restriction-revision", {
    code: "RULE-REVISION",
    discountType: "percent",
    amount: 1000,
    limitUsageToItems: 0,
    includedProductIds: ["mug"],
  });
  expect(
    (
      await op("tancommerceApplyCoupon", {
        token: owner,
        method: "POST",
        input: { code: "RULE-REVISION" },
      })
    ).status,
  ).toBe(200);
  const reviewedVersion = await getQuoteVersion(owner);
  await commitDocument("coupon", "restriction-revision", {
    code: "RULE-REVISION",
    status: "active",
    discountType: "percent",
    amount: 1000,
    limitUsageToItems: 2,
    includedProductIds: ["mug"],
    excludedProductIds: ["draft-mug"],
    published: false,
  });

  const stale = await confirm(owner, reviewedVersion, crypto.randomUUID());
  expect(stale.status).toBe(409);
  expect(
    z
      .object({ error: z.object({ details: z.object({ reason: z.string() }).optional() }) })
      .parse(await stale.json()).error.details,
  ).toMatchObject({ reason: "QUOTE_CHANGED" });
}, 30_000);

it("invalidates a reviewed quote when product category eligibility changes but still matches", async () => {
  await commitDocument("product_category", "cups", { name: "Cups", published: true });
  await commitDocument("product_category", "plates", { name: "Plates", published: true });
  await commitDocument("product", "mug", {
    title: "Mug",
    categories: ["cups"],
    published: true,
  });
  await setItem(owner, "sand", 1);
  await createCoupon("category-revision", {
    code: "CATEGORY-REVISION",
    discountType: "percent",
    amount: 1000,
    includedCategoryIds: ["cups", "plates"],
  });
  expect(
    (
      await op("tancommerceApplyCoupon", {
        token: owner,
        method: "POST",
        input: { code: "CATEGORY-REVISION" },
      })
    ).status,
  ).toBe(200);
  const reviewedVersion = await getQuoteVersion(owner);
  await commitDocument("product", "mug", {
    title: "Mug",
    categories: ["plates"],
    published: true,
  });

  const stale = await confirm(owner, reviewedVersion, crypto.randomUUID());
  expect(stale.status).toBe(409);
  expect(
    z
      .object({ error: z.object({ details: z.object({ reason: z.string() }).optional() }) })
      .parse(await stale.json()).error.details,
  ).toMatchObject({ reason: "QUOTE_CHANGED" });
}, 30_000);

it("does not reserve beyond a coupon's global use limit under concurrent confirmations", async () => {
  await writeVariant("sand", { priceCents: 2300, inventory: 10 });
  await setItem(owner, "sand", 1);
  await setItem(otherShopper, "slate", 1);
  await createCoupon("single-use", {
    code: "SINGLE-USE",
    discountType: "percent",
    amount: 1000,
    currency: "USD",
    usageLimit: 1,
  });

  for (const token of [owner, otherShopper]) {
    const applied = await op("tancommerceApplyCoupon", {
      token,
      method: "POST",
      input: { code: "SINGLE-USE" },
    });
    expect(applied.status).toBe(200);
  }

  const [firstVersion, secondVersion] = await Promise.all([
    getQuoteVersion(owner),
    getQuoteVersion(otherShopper),
  ]);
  const confirmations = await Promise.all([
    confirm(owner, firstVersion, randomUUID()),
    confirm(otherShopper, secondVersion, randomUUID()),
  ]);
  expect(confirmations.map(({ status }) => status).sort((left, right) => left - right)).toEqual([
    200, 409,
  ]);
  const rejected = confirmations.find(({ status }) => status === 409);
  expect(rejected && (await rejected.json())).toMatchObject({
    error: { details: { reason: "COUPON_UNAVAILABLE" } },
  });
}, 30_000);

it("counts paid and held coupon uses globally and applies the shopper limit independently", async () => {
  await writeVariant("sand", { priceCents: 2300, inventory: 10 });
  await setItem(owner, "sand", 1);
  await setItem(otherShopper, "sand", 1);
  await setItem(guest, "sand", 1);
  await createCoupon("one-per-shopper", {
    code: "ONE-PER-SHOPPER",
    discountType: "percent",
    amount: 1000,
    currency: "USD",
    usageLimit: 2,
    usageLimitPerUser: 1,
  });
  for (const token of [owner, otherShopper, guest]) {
    const applied = await op("tancommerceApplyCoupon", {
      token,
      method: "POST",
      input: { code: "ONE-PER-SHOPPER" },
    });
    expect(applied.status).toBe(200);
  }

  const firstVersion = await getQuoteVersion(owner);
  const firstRequestId = randomUUID();
  const firstResponse = await confirm(owner, firstVersion, firstRequestId);
  expect(firstResponse.status).toBe(200);
  const firstCheckout = z
    .object({ result: z.object({ id: z.string() }) })
    .parse(await firstResponse.json()).result;
  const retry = await confirm(owner, firstVersion, firstRequestId);
  expect(retry.status).toBe(200);
  expect(await retry.json()).toMatchObject({ result: { id: firstCheckout.id } });

  const stripe = stripeFixture();
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", webhookSecret);
  expect((await start(owner, firstCheckout.id)).status).toBe(200);
  const [session] = stripe.created.values();
  if (!session) {
    throw new Error("Stripe session was not created");
  }
  stripe.capture(session);
  expect((await webhook(checkoutEvent("evt_coupon_per_shopper", session))).status).toBe(204);

  expect((await op("tancommerceGetCheckoutQuote", { token: owner })).status).toBe(409);
  expect((await op("tancommerceGetCheckoutQuote", { token: otherShopper })).status).toBe(200);
  const secondConfirmation = await confirm(
    otherShopper,
    await getQuoteVersion(otherShopper),
    randomUUID(),
  );
  expect(secondConfirmation.status).toBe(200);
  expect((await op("tancommerceGetCheckoutQuote", { token: guest })).status).toBe(409);
}, 30_000);

it("uses the host's stable guest identity for per-shopper coupon limits", async () => {
  await writeVariant("sand", { priceCents: 2300, inventory: 10 });
  await setItem(guest, "sand", 1);
  await setItem(owner, "sand", 1);
  await setItem(otherShopper, "sand", 1);
  await createCoupon("guest-per-shopper", {
    code: "GUEST-PER-SHOPPER",
    discountType: "percent",
    amount: 1000,
    currency: "USD",
    usageLimitPerUser: 1,
  });
  for (const token of [guest, owner, otherShopper]) {
    const applied = await op("tancommerceApplyCoupon", {
      token,
      method: "POST",
      input: { code: "GUEST-PER-SHOPPER" },
    });
    expect(applied.status).toBe(200);
  }

  const checkout = await confirmShopper(guest);
  const stripe = stripeFixture();
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", webhookSecret);
  expect((await start(guest, checkout.id)).status).toBe(200);
  const [session] = stripe.created.values();
  if (!session) {
    throw new Error("Stripe checkout session was not created");
  }
  stripe.capture(session);
  expect((await webhook(checkoutEvent("evt_guestcouponpaid", session))).status).toBe(204);

  expect((await op("tancommerceGetCheckoutQuote", { token: guest })).status).toBe(409);
  expect((await op("tancommerceGetCheckoutQuote", { token: owner })).status).toBe(200);
  expect((await op("tancommerceGetCheckoutQuote", { token: otherShopper })).status).toBe(200);
}, 30_000);

it("makes an expired checkout hold available to another coupon shopper", async () => {
  await writeVariant("sand", { priceCents: 2300, inventory: 10 });
  await setItem(owner, "sand", 1);
  await setItem(otherShopper, "sand", 1);
  await createCoupon("expired-hold", {
    code: "EXPIRED-HOLD",
    discountType: "percent",
    amount: 1000,
    currency: "USD",
    usageLimit: 1,
  });
  expect(
    (
      await op("tancommerceApplyCoupon", {
        token: owner,
        method: "POST",
        input: { code: "EXPIRED-HOLD" },
      })
    ).status,
  ).toBe(200);
  const checkout = await confirmShopper(owner);
  const attempt = await getAs(context, { collection: "checkout_attempt", id: checkout.id });
  if (!attempt) {
    throw new Error("Checkout reservation was not stored");
  }

  const time = vi.spyOn(Date, "now").mockReturnValue(Number(attempt.doc.expiresAt) + 1);
  try {
    const available = await op("tancommerceApplyCoupon", {
      token: otherShopper,
      method: "POST",
      input: { code: "EXPIRED-HOLD" },
    });
    expect(available.status).toBe(200);
    expect((await confirmShopper(otherShopper)).id).toBeTruthy();
  } finally {
    time.mockRestore();
  }
}, 30_000);

it("makes a coupon use available again after its unpaid checkout is cancelled", async () => {
  await writeVariant("sand", { priceCents: 2300, inventory: 10 });
  await setItem(owner, "sand", 1);
  await setItem(otherShopper, "sand", 1);
  await setItem(guest, "sand", 1);
  await createCoupon("released-use", {
    code: "RELEASED-USE",
    discountType: "percent",
    amount: 1000,
    currency: "USD",
    usageLimit: 1,
  });
  expect(
    (
      await op("tancommerceApplyCoupon", {
        token: owner,
        method: "POST",
        input: { code: "RELEASED-USE" },
      })
    ).status,
  ).toBe(200);

  const checkout = await confirmShopper(owner);
  const blocked = await op("tancommerceApplyCoupon", {
    token: otherShopper,
    method: "POST",
    input: { code: "RELEASED-USE" },
  });
  expect(blocked.status).toBe(409);

  const stripe = stripeFixture();
  expect((await start(owner, checkout.id)).status).toBe(200);
  const cancelled = await op("tancommerceCancelCheckout", {
    token: owner,
    method: "POST",
    input: { checkoutId: checkout.id },
  });
  expect(await cancelled.json()).toMatchObject({
    result: { checkoutId: checkout.id, outcome: "cancelled" },
  });
  expect(stripe.expirations).toEqual(["cs_test_1"]);

  const available = await op("tancommerceApplyCoupon", {
    token: otherShopper,
    method: "POST",
    input: { code: "RELEASED-USE" },
  });
  expect(available.status).toBe(200);
  const retry = await confirmShopper(otherShopper);
  expect(retry.id).toBeTruthy();

  vi.stubEnv("STRIPE_WEBHOOK_SECRET", webhookSecret);
  expect((await start(otherShopper, retry.id)).status).toBe(200);
  const sessions = [...stripe.created.values()];
  const latestSession = sessions.at(-1);
  if (sessions.length !== 2 || !latestSession) {
    throw new Error("Stripe checkout sessions were not created");
  }
  latestSession.status = "complete";
  const failure = checkoutEvent(
    "evt_couponusefailed",
    latestSession,
    "checkout.session.async_payment_failed",
    false,
  );
  expect((await webhook(failure)).status).toBe(204);
  expect(
    (await getAs(context, { collection: "checkout_attempt", id: retry.id }))?.doc,
  ).toMatchObject({
    paymentStatus: "failed",
    reservationState: "released",
    releaseReason: "definitive_failure",
  });

  const afterFailure = await op("tancommerceApplyCoupon", {
    token: guest,
    method: "POST",
    input: { code: "RELEASED-USE" },
  });
  expect(afterFailure.status).toBe(200);
  expect((await confirmShopper(guest)).id).toBeTruthy();
}, 30_000);

it("rejects unknown, disabled, expired and mixed-currency coupons without storing them", async () => {
  await setItem(owner, "sand", 1);
  await createCoupon("disabled", {
    code: "DISABLED",
    discountType: "percent",
    amount: 1000,
    status: "disabled",
  });
  await createCoupon("expired", {
    code: "EXPIRED",
    discountType: "percent",
    amount: 1000,
    expiresAt: new Date(Date.now() - 60_000).toISOString(),
  });
  await createCoupon("foreign", {
    code: "FOREIGN",
    discountType: "fixed_cart",
    amount: 100,
    currency: "EUR",
  });
  await expect(
    createCoupon("invalid-percent", {
      code: "TOO-MUCH",
      discountType: "percent",
      amount: 10_001,
    }),
  ).rejects.toThrow("Percentage coupons cannot exceed 100 percent.");
  await expect(
    createCoupon("zero-without-free-shipping", {
      code: "ZERO-DISCOUNT",
      discountType: "fixed_cart",
      amount: 0,
    }),
  ).rejects.toThrow("enable free shipping");

  for (const code of ["MISSING", "DISABLED", "EXPIRED", "FOREIGN"]) {
    const response = await op("tancommerceApplyCoupon", {
      token: owner,
      method: "POST",
      input: { code },
    });
    expect(response.status).toBe(409);
    expect(
      z.object({ error: z.object({ message: z.string() }) }).parse(await response.json()).error
        .message,
    ).toBe("This coupon could not be applied to your cart.");
  }
  const cart = z
    .object({ result: z.record(z.string(), z.unknown()) })
    .parse(await (await op("tancommerceGetCart", { token: owner })).json());
  expect(cart.result.items).toMatchObject([{ variantId: "sand" }]);
  expect(cart.result).not.toHaveProperty("couponCode");
}, 30_000);

it("matches WooCommerce's coupon expiry second boundary", async () => {
  const expiresAt = Math.floor(Date.now() / 1000) * 1000;
  const clock = vi.spyOn(Date, "now").mockReturnValue(expiresAt + 999);
  try {
    await writeVariant("sand", { priceCents: 2300, inventory: 10 });
    await setItem(owner, "sand", 1);
    await createCoupon("expires-at-second-boundary", {
      code: "EXPIRES-AT-SECOND-BOUNDARY",
      discountType: "percent",
      amount: 1000,
      expiresAt: new Date(expiresAt).toISOString(),
    });

    const eligible = await op("tancommerceApplyCoupon", {
      token: owner,
      method: "POST",
      input: { code: "EXPIRES-AT-SECOND-BOUNDARY" },
    });
    expect(eligible.status).toBe(200);
    expect((await readCouponDiscountQuote()).adjustments.discount).toBe(230);

    clock.mockReturnValue(expiresAt + 1000);
    const expired = await op("tancommerceApplyCoupon", {
      token: owner,
      method: "POST",
      input: { code: "EXPIRES-AT-SECOND-BOUNDARY" },
    });
    expect(expired.status).toBe(409);
  } finally {
    clock.mockRestore();
  }
}, 30_000);

it("rejects a reviewed quote after its coupon expires without creating a checkout reservation", async () => {
  const startedAt = Date.now();
  const couponExpiresAt = startedAt + 60_000;
  const clock = vi.spyOn(Date, "now").mockReturnValue(startedAt);
  try {
    await writeVariant("sand", { priceCents: 2300, inventory: 10 });
    await setItem(owner, "sand", 1);
    await createCoupon("expires-after-review", {
      code: "EXPIRES-AFTER-REVIEW",
      discountType: "percent",
      amount: 1000,
      expiresAt: new Date(couponExpiresAt).toISOString(),
    });
    await applyCoupon("EXPIRES-AFTER-REVIEW");
    const reviewedVersion = await getQuoteVersion(owner);

    clock.mockReturnValue((Math.floor(couponExpiresAt / 1000) + 1) * 1000);
    const requestId = crypto.randomUUID();
    const expired = await confirm(owner, reviewedVersion, requestId);
    expect(expired.status).toBe(409);
    expect(
      z.object({ error: z.object({ message: z.string() }) }).parse(await expired.json()).error
        .message,
    ).toBe("This coupon could not be applied to your cart.");
    expect(await getAs(context, { collection: "checkout_attempt", id: requestId })).toBeNull();
  } finally {
    clock.mockRestore();
  }
}, 30_000);

it("enforces coupon spend thresholds against the current merchandise subtotal", async () => {
  await writeVariant("sand", { priceCents: 999, inventory: 10 });
  await setItem(owner, "sand", 1);
  await createCoupon("spend-range", {
    code: "SPEND-RANGE",
    discountType: "percent",
    amount: 1000,
    currency: "USD",
    minimumSpendAmount: 1000,
    maximumSpendAmount: 2000,
  });

  const belowMinimum = await op("tancommerceApplyCoupon", {
    token: owner,
    method: "POST",
    input: { code: "SPEND-RANGE" },
  });
  expect(belowMinimum.status).toBe(409);
  expect(await (await op("tancommerceGetCart", { token: owner })).json()).not.toMatchObject({
    result: { couponCode: "SPEND-RANGE" },
  });

  await writeVariant("sand", { priceCents: 1000, inventory: 10 });
  const atMinimum = await op("tancommerceApplyCoupon", {
    token: owner,
    method: "POST",
    input: { code: "SPEND-RANGE" },
  });
  expect(atMinimum.status).toBe(200);
  let quote = await op("tancommerceGetCheckoutQuote", { token: owner });
  expect(quote.status).toBe(200);

  await writeVariant("slate", { priceCents: 1000, inventory: 10 });
  await setItem(owner, "slate", 1);
  quote = await op("tancommerceGetCheckoutQuote", { token: owner });
  expect(quote.status).toBe(200);

  await writeVariant("slate", { priceCents: 1001, inventory: 10 });
  quote = await op("tancommerceGetCheckoutQuote", { token: owner });
  expect(quote.status).toBe(409);
  expect(
    z.object({ error: z.object({ message: z.string() }) }).parse(await quote.json()).error.message,
  ).toBe("This coupon could not be applied to your cart.");
}, 30_000);

it("rejects invalid coupon spend ranges and threshold currency mismatches", async () => {
  await setItem(owner, "sand", 1);
  await expect(
    createCoupon("invalid-spend-range", {
      code: "INVALID-SPEND-RANGE",
      discountType: "percent",
      amount: 1000,
      currency: "USD",
      minimumSpendAmount: 2000,
      maximumSpendAmount: 1000,
    }),
  ).rejects.toThrow("Minimum spend cannot exceed maximum spend.");
  await createCoupon("default-threshold-currency", {
    code: "DEFAULT-THRESHOLD-CURRENCY",
    discountType: "percent",
    amount: 1000,
    minimumSpendAmount: 1000,
  });
  expect(
    (await getAs(context, { collection: "coupon", id: "default-threshold-currency" }))?.doc
      .currency,
  ).toBe("USD");
  await expect(
    createCoupon("empty-threshold-currency", {
      code: "EMPTY-THRESHOLD-CURRENCY",
      discountType: "percent",
      amount: 1000,
      currency: "",
      minimumSpendAmount: 1000,
    }),
  ).rejects.toThrow("Choose the currency for this fixed discount or spend rule.");
  await expect(
    createCoupon("negative-spend", {
      code: "NEGATIVE-SPEND",
      discountType: "percent",
      amount: 1000,
      currency: "USD",
      minimumSpendAmount: -1,
    }),
  ).rejects.toThrow("Enter a non-negative whole-number minimum spend.");
  await expect(
    createCoupon("negative-usage-limit", {
      code: "NEGATIVE-USAGE-LIMIT",
      discountType: "percent",
      amount: 1000,
      usageLimit: -1,
    }),
  ).rejects.toThrow("Enter a non-negative whole number.");
  await expect(
    createCoupon("negative-shopper-usage-limit", {
      code: "NEGATIVE-SHOPPER-USAGE-LIMIT",
      discountType: "percent",
      amount: 1000,
      usageLimitPerUser: -1,
    }),
  ).rejects.toThrow("Enter a non-negative whole number.");
  expect(
    (
      await op("tancommerceApplyCoupon", {
        token: owner,
        method: "POST",
        input: { code: "INVALID-SPEND-RANGE" },
      })
    ).status,
  ).toBe(409);

  await createCoupon("other-spend-currency", {
    code: "OTHER-SPEND-CURRENCY",
    discountType: "percent",
    amount: 1000,
    currency: "EUR",
    minimumSpendAmount: 1000,
  });
  expect(
    (
      await op("tancommerceApplyCoupon", {
        token: owner,
        method: "POST",
        input: { code: "OTHER-SPEND-CURRENCY" },
      })
    ).status,
  ).toBe(409);
}, 30_000);

it("revalidates changed coupon rules and carries the accepted discount into a paid order", async () => {
  const stripe = stripeFixture();
  await setItem(owner, "sand", 2);
  await createCoupon("update-me", {
    code: "CHANGING",
    discountType: "percent",
    amount: 1000,
  });
  expect(
    (
      await op("tancommerceApplyCoupon", {
        token: owner,
        method: "POST",
        input: { code: "CHANGING" },
      })
    ).status,
  ).toBe(200);
  const reviewedVersion = await getQuoteVersion(owner);
  await commitDocument("coupon", "update-me", {
    code: "CHANGING",
    status: "active",
    discountType: "percent",
    amount: 2000,
    published: false,
  });

  const stale = await confirm(owner, reviewedVersion, crypto.randomUUID());
  expect(stale.status).toBe(409);
  expect(
    z
      .object({ error: z.object({ details: z.object({ reason: z.string() }).optional() }) })
      .parse(await stale.json()).error.details,
  ).toMatchObject({ reason: "QUOTE_CHANGED" });

  const currentVersion = await getQuoteVersion(owner);
  const confirmed = await confirm(owner, currentVersion, crypto.randomUUID());
  expect(confirmed.status).toBe(200);
  const checkout = z
    .object({
      result: z.object({
        id: z.string(),
        payableAmount: z.number(),
        adjustments: z.object({ discount: z.number() }),
      }),
    })
    .parse(await confirmed.json()).result;
  expect(checkout).toMatchObject({ payableAmount: 3680, adjustments: { discount: 920 } });

  const started = await start(owner, checkout.id);
  expect(started.status).toBe(200);
  const session = [...stripe.created.values()][0];
  expect(session).toBeDefined();
  if (!session) {
    throw new Error("Stripe checkout session was not created.");
  }
  expect(session.amount_total).toBe(3680);
  stripe.capture(session);
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", webhookSecret);
  const settled = await webhook(checkoutEvent("evt_couponpaid", session));
  expect(settled.status).toBe(204);

  const order = await getAs(context, { collection: "order", id: checkout.id });
  expect(order?.doc).toMatchObject({
    amount: 3680,
    pricingSnapshot: {
      adjustments: { discount: 920 },
      payableAmount: 3680,
      coupon: { couponId: "update-me", code: "CHANGING", discount: 920 },
    },
  });
}, 30_000);

it("persists the same confirmed pricing snapshot for a verified alternate provider", async () => {
  await setItem(owner, "sand", 1);
  await createCoupon("provider-coupon", {
    code: "PROVIDER10",
    discountType: "percent",
    amount: 1000,
  });
  expect(
    (
      await op("tancommerceApplyCoupon", {
        token: owner,
        method: "POST",
        input: { code: "PROVIDER10" },
      })
    ).status,
  ).toBe(200);
  const taxBreakdown = {
    lines: [
      {
        variantId: "sand",
        taxClass: "",
        amount: 2070,
        netAmount: 2070,
        taxes: [{ rateId: "standard-us", amount: 207 }],
        taxAmount: 207,
        grossAmount: 2277,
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
    taxAmount: 207,
  };
  setAdjustments({ shipping: 0, discount: 0, tax: 207, taxBreakdown });
  const checkout = await confirm(owner, await getQuoteVersion(owner), crypto.randomUUID());
  expect(checkout.status).toBe(200);
  const checkoutId = z.object({ result: z.object({ id: z.string() }) }).parse(await checkout.json())
    .result.id;
  const started = await op("tancommerceStartProviderCheckout", {
    token: owner,
    method: "POST",
    input: { checkoutId, customerEmail: "buyer@example.com" },
  });
  expect(started.status).toBe(200);
  const reconciled = await op("tancommerceReconcileProviderCheckout", {
    token: owner,
    method: "POST",
    input: { checkoutId },
  });
  expect(reconciled.status).toBe(200);
  expect(providerVerify).toHaveBeenCalledWith(
    expect.objectContaining({ amount: { amount: 2277, currency: "USD" } }),
  );
  expect(
    z.object({ result: z.object({ status: z.string() }) }).parse(await reconciled.json()),
  ).toMatchObject({ result: { status: "paid" } });
  const order = await getAs(context, { collection: "order", id: checkoutId });
  expect(order?.doc).toMatchObject({
    amount: 2277,
    pricingSnapshot: {
      adjustments: { discount: 230, tax: 207, taxBreakdown },
      payableAmount: 2277,
      coupon: { code: "PROVIDER10", discount: 230 },
    },
  });
}, 30_000);

it("preserves coupon input order while applying WooCommerce independent tie-breaks", async () => {
  await writeVariant("sand", { priceCents: 10_000, inventory: 10 });
  await createCoupon("stack-first", {
    code: "STACK-FIRST",
    discountType: "percent",
    amount: 1000,
  });
  await createCoupon("stack-second", {
    code: "STACK-SECOND",
    discountType: "percent",
    amount: 1000,
    usageLimit: 1,
  });
  await setItem(owner, "sand", 1);
  await applyCoupon("STACK-FIRST");
  await applyCoupon("STACK-SECOND");

  const cart = await op("tancommerceGetCart", { token: owner });
  expect(await cart.json()).toMatchObject({
    result: { couponCode: "STACK-FIRST", couponCodes: ["STACK-FIRST", "STACK-SECOND"] },
  });

  const quoteResponse = await checkoutQuote(owner);
  expect(quoteResponse.status).toBe(200);
  const quote = z
    .object({
      result: z.object({
        adjustments: z.object({ discount: z.number() }),
        coupons: z.array(
          z.object({
            code: z.string(),
            discount: z.number(),
            calculationMode: z.enum(["independent", "sequential"]),
            calculationPolicyRevision: z.number(),
            calculationOrder: z.number(),
          }),
        ),
      }),
    })
    .parse(await quoteResponse.json()).result;
  expect(quote).toMatchObject({
    adjustments: { discount: 2000 },
    coupons: [
      {
        code: "STACK-FIRST",
        discount: 1000,
        calculationMode: "independent",
        calculationPolicyRevision: 0,
        calculationOrder: 1,
      },
      {
        code: "STACK-SECOND",
        discount: 1000,
        calculationMode: "independent",
        calculationPolicyRevision: 0,
        calculationOrder: 0,
      },
    ],
  });
  expect(resolveAdjustment.mock.calls.at(-1)?.[0].coupons?.map(({ code }) => code)).toEqual([
    "STACK-FIRST",
    "STACK-SECOND",
  ]);

  const duplicate = await op("tancommerceApplyCoupon", {
    token: owner,
    method: "POST",
    input: { code: "STACK-FIRST" },
  });
  expect(duplicate.status).toBe(409);

  const confirmed = await confirm(owner, await getQuoteVersion(owner), crypto.randomUUID());
  expect(confirmed.status).toBe(200);
  const checkoutId = z
    .object({ result: z.object({ id: z.string() }) })
    .parse(await confirmed.json()).result.id;
  const reservation = await getAs(context, { collection: "checkout_attempt", id: checkoutId });
  expect(reservation?.doc).toMatchObject({
    couponCode: "STACK-FIRST",
    couponCodes: ["STACK-FIRST", "STACK-SECOND"],
  });
  expect(readReservation(reservation?.doc).quote.coupons).toMatchObject([
    { code: "STACK-FIRST", discount: 1000, freeShipping: false, calculationOrder: 1 },
    { code: "STACK-SECOND", discount: 1000, freeShipping: false, calculationOrder: 0 },
  ]);

  const consumedCoupon = await op("tancommerceApplyCoupon", {
    token: otherShopper,
    method: "POST",
    input: { code: "STACK-SECOND" },
  });
  expect(consumedCoupon.status).toBe(409);
}, 30_000);

it("calculates same-priority coupons in shopper order when sequential discounts are enabled", async () => {
  await commitDocument("store_settings", "coupon-calculation", {
    key: "coupon_calculation",
    valueJson: "sequential",
    published: false,
  });
  const publicSetting = await getAs(publicContext(), {
    collection: "store_settings",
    id: "coupon-calculation",
  });
  expect(publicSetting?.doc.valueJson).toBeUndefined();
  await expect(
    saveAs(publicContext(), {
      collection: "store_settings",
      id: "public-coupon-calculation",
      doc: { key: "coupon_calculation", valueJson: "independent" },
    }),
  ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  await writeVariant("sand", { priceCents: 10_000, inventory: 10 });
  await createCoupon("sequential-first", {
    code: "SEQUENTIAL-FIRST",
    discountType: "percent",
    amount: 2000,
  });
  await createCoupon("sequential-second", {
    code: "SEQUENTIAL-SECOND",
    discountType: "percent",
    amount: 1000,
  });
  await setItem(owner, "sand", 1);
  await applyCoupon("SEQUENTIAL-FIRST");
  await applyCoupon("SEQUENTIAL-SECOND");

  const quoteResponse = await checkoutQuote(owner);
  expect(quoteResponse.status).toBe(200);
  const quote = z
    .object({
      result: z.object({
        adjustments: z.object({ discount: z.number() }),
        coupons: z.array(
          z.object({
            code: z.string(),
            discount: z.number(),
            calculationMode: z.enum(["independent", "sequential"]),
            calculationPolicyRevision: z.number(),
            calculationOrder: z.number(),
          }),
        ),
      }),
    })
    .parse(await quoteResponse.json()).result;
  expect(quote.adjustments.discount).toBe(2800);
  expect(quote.coupons).toMatchObject([
    {
      code: "SEQUENTIAL-FIRST",
      discount: 2000,
      calculationMode: "sequential",
      calculationPolicyRevision: 1,
      calculationOrder: 0,
    },
    {
      code: "SEQUENTIAL-SECOND",
      discount: 800,
      calculationMode: "sequential",
      calculationPolicyRevision: 1,
      calculationOrder: 1,
    },
  ]);

  const confirmed = await confirm(owner, await getQuoteVersion(owner), crypto.randomUUID());
  expect(confirmed.status).toBe(200);
  const checkoutId = z
    .object({ result: z.object({ id: z.string() }) })
    .parse(await confirmed.json()).result.id;
  const reservation = await getAs(context, { collection: "checkout_attempt", id: checkoutId });
  expect(readReservation(reservation?.doc).quote.coupons).toMatchObject([
    {
      code: "SEQUENTIAL-FIRST",
      discount: 2000,
      calculationMode: "sequential",
      calculationPolicyRevision: 1,
      calculationOrder: 0,
    },
    {
      code: "SEQUENTIAL-SECOND",
      discount: 800,
      calculationMode: "sequential",
      calculationPolicyRevision: 1,
      calculationOrder: 1,
    },
  ]);
}, 30_000);

it("orders different coupon types by WooCommerce priority", async () => {
  await writeVariant("sand", { priceCents: 10_000, inventory: 10 });
  await createCoupon("type-priority-percent", {
    code: "TYPE-PRIORITY-PERCENT",
    discountType: "percent",
    amount: 1000,
  });
  await createCoupon("type-priority-fixed-product", {
    code: "TYPE-PRIORITY-FIXED-PRODUCT",
    discountType: "fixed_product",
    amount: 500,
    currency: "USD",
  });
  await setItem(owner, "sand", 1);
  await applyCoupon("TYPE-PRIORITY-PERCENT");
  await applyCoupon("TYPE-PRIORITY-FIXED-PRODUCT");

  const quoteResponse = await checkoutQuote(owner);
  expect(quoteResponse.status).toBe(200);
  const quote = z
    .object({
      result: z.object({
        adjustments: z.object({ discount: z.number() }),
        coupons: z.array(
          z.object({
            code: z.string(),
            discount: z.number(),
            calculationOrder: z.number(),
          }),
        ),
      }),
    })
    .parse(await quoteResponse.json()).result;
  expect(quote.adjustments.discount).toBe(1500);
  expect(quote.coupons).toMatchObject([
    { code: "TYPE-PRIORITY-PERCENT", discount: 1000, calculationOrder: 1 },
    { code: "TYPE-PRIORITY-FIXED-PRODUCT", discount: 500, calculationOrder: 0 },
  ]);
  expect(resolveAdjustment.mock.calls.at(-1)?.[0].coupons?.map(({ code }) => code)).toEqual([
    "TYPE-PRIORITY-PERCENT",
    "TYPE-PRIORITY-FIXED-PRODUCT",
  ]);
}, 30_000);

it("uses amount as the independent same-type coupon tie-break", async () => {
  await writeVariant("sand", { priceCents: 10_000, inventory: 10 });
  await createCoupon("amount-first-large", {
    code: "AMOUNT-FIRST-LARGE",
    discountType: "percent",
    amount: 2000,
  });
  await createCoupon("amount-second-small", {
    code: "AMOUNT-SECOND-SMALL",
    discountType: "percent",
    amount: 1000,
  });
  await setItem(owner, "sand", 1);
  await applyCoupon("AMOUNT-FIRST-LARGE");
  await applyCoupon("AMOUNT-SECOND-SMALL");

  const quoteResponse = await checkoutQuote(owner);
  expect(quoteResponse.status).toBe(200);
  const quote = z
    .object({
      result: z.object({
        adjustments: z.object({ discount: z.number() }),
        coupons: z.array(
          z.object({ code: z.string(), discount: z.number(), calculationOrder: z.number() }),
        ),
      }),
    })
    .parse(await quoteResponse.json()).result;
  expect(quote.adjustments.discount).toBe(3000);
  expect(quote.coupons).toMatchObject([
    { code: "AMOUNT-FIRST-LARGE", discount: 2000, calculationOrder: 1 },
    { code: "AMOUNT-SECOND-SMALL", discount: 1000, calculationOrder: 0 },
  ]);
}, 30_000);

it("prioritizes item limits ahead of application order in sequential mode", async () => {
  await commitDocument("store_settings", "coupon-calculation", {
    key: "coupon_calculation",
    valueJson: "sequential",
    published: false,
  });
  await writeVariant("sand", { priceCents: 10_000, inventory: 10 });
  await createCoupon("item-limit-first-wide", {
    code: "ITEM-LIMIT-FIRST-WIDE",
    discountType: "percent",
    amount: 2000,
    limitUsageToItems: 2,
  });
  await createCoupon("item-limit-second-narrow", {
    code: "ITEM-LIMIT-SECOND-NARROW",
    discountType: "percent",
    amount: 1000,
    limitUsageToItems: 1,
  });
  await setItem(owner, "sand", 2);
  await applyCoupon("ITEM-LIMIT-FIRST-WIDE");
  await applyCoupon("ITEM-LIMIT-SECOND-NARROW");

  const quoteResponse = await checkoutQuote(owner);
  expect(quoteResponse.status).toBe(200);
  const quote = z
    .object({
      result: z.object({
        adjustments: z.object({ discount: z.number() }),
        coupons: z.array(
          z.object({
            code: z.string(),
            discount: z.number(),
            calculationMode: z.enum(["independent", "sequential"]),
            calculationOrder: z.number(),
          }),
        ),
      }),
    })
    .parse(await quoteResponse.json()).result;
  expect(quote.adjustments.discount).toBe(4800);
  expect(quote.coupons).toMatchObject([
    {
      code: "ITEM-LIMIT-FIRST-WIDE",
      discount: 3800,
      calculationMode: "sequential",
      calculationOrder: 1,
    },
    {
      code: "ITEM-LIMIT-SECOND-NARROW",
      discount: 1000,
      calculationMode: "sequential",
      calculationOrder: 0,
    },
  ]);
}, 30_000);

it("rejects unsupported coupon calculation modes", async () => {
  await expect(
    commitDocument("store_settings", "coupon-calculation", {
      key: "coupon_calculation",
      valueJson: "in-the-future",
      published: false,
    }),
  ).rejects.toThrow();
  expect(await getAs(context, { collection: "store_settings", id: "coupon-calculation" })).toBe(
    null,
  );
});

it("invalidates a reviewed quote when coupon calculation policy changes without changing its total", async () => {
  await commitDocument("store_settings", "coupon-calculation", {
    key: "coupon_calculation",
    valueJson: "sequential",
    published: false,
  });
  await writeVariant("sand", { priceCents: 10_000, inventory: 10 });
  await createCoupon("z-fixed-coupon", {
    code: "Z-FIXED-COUPON",
    discountType: "fixed_product",
    amount: 500,
    currency: "USD",
  });
  await createCoupon("a-fixed-coupon", {
    code: "A-FIXED-COUPON",
    discountType: "fixed_product",
    amount: 500,
    currency: "USD",
  });
  await setItem(owner, "sand", 1);
  await applyCoupon("Z-FIXED-COUPON");
  await applyCoupon("A-FIXED-COUPON");
  const reviewedVersion = await getQuoteVersion(owner);

  const setting = await getAs(context, {
    collection: "store_settings",
    id: "coupon-calculation",
  });
  const settingRevision = z.number().int().positive().parse(setting?.doc._revision);
  await commitDocument(
    "store_settings",
    "coupon-calculation",
    { key: "coupon_calculation", valueJson: "independent", published: false },
    { expectedRevision: settingRevision },
  );

  const staleConfirmation = await confirm(owner, reviewedVersion, crypto.randomUUID());
  expect(staleConfirmation.status).toBe(409);
  const currentVersion = await getQuoteVersion(owner);
  expect(currentVersion).not.toBe(reviewedVersion);
  expect((await confirm(owner, currentVersion, crypto.randomUUID())).status).toBe(200);
}, 30_000);

it("replaces prior coupons with an individual-use coupon and rejects later stacking", async () => {
  await writeVariant("sand", { priceCents: 10_000, inventory: 10 });
  await createCoupon("stackable", {
    code: "STACKABLE",
    discountType: "percent",
    amount: 1000,
  });
  await createCoupon("solo", {
    code: "SOLO",
    discountType: "percent",
    amount: 2000,
    individualUse: true,
  });
  await createCoupon("unavailable-solo", {
    code: "UNAVAILABLE-SOLO",
    discountType: "percent",
    amount: 2000,
    individualUse: true,
    minimumSpendAmount: 20_000,
    currency: "USD",
  });
  await createCoupon("later-stackable", {
    code: "LATER-STACKABLE",
    discountType: "percent",
    amount: 500,
  });
  await setItem(owner, "sand", 1);
  await applyCoupon("STACKABLE");
  const unavailableReplacement = await op("tancommerceApplyCoupon", {
    token: owner,
    method: "POST",
    input: { code: "UNAVAILABLE-SOLO" },
  });
  expect(unavailableReplacement.status).toBe(409);
  expect(await (await op("tancommerceGetCart", { token: owner })).json()).toMatchObject({
    result: { couponCodes: ["STACKABLE"] },
  });
  await applyCoupon("SOLO");

  const cart = await op("tancommerceGetCart", { token: owner });
  const beforeRejectedCoupon = await cart.json();
  expect(beforeRejectedCoupon).toMatchObject({
    result: { couponCode: "SOLO", couponCodes: ["SOLO"] },
  });
  const rejected = await op("tancommerceApplyCoupon", {
    token: owner,
    method: "POST",
    input: { code: "LATER-STACKABLE" },
  });
  expect(rejected.status).toBe(409);
  expect(await (await op("tancommerceGetCart", { token: owner })).json()).toEqual(
    beforeRejectedCoupon,
  );
}, 30_000);

it("removes one applied coupon or clears the whole stack", async () => {
  await writeVariant("sand", { priceCents: 10_000, inventory: 10 });
  await createCoupon("remove-first", {
    code: "REMOVE-FIRST",
    discountType: "percent",
    amount: 1000,
  });
  await createCoupon("remove-second", {
    code: "REMOVE-SECOND",
    discountType: "percent",
    amount: 2000,
  });
  await setItem(owner, "sand", 1);
  await applyCoupon("REMOVE-FIRST");
  await applyCoupon("REMOVE-SECOND");

  expect(
    (
      await op("tancommerceRemoveCoupon", {
        token: owner,
        method: "POST",
        input: { code: "REMOVE-FIRST" },
      })
    ).status,
  ).toBe(200);
  expect(await (await op("tancommerceGetCart", { token: owner })).json()).toMatchObject({
    result: { couponCode: "REMOVE-SECOND", couponCodes: ["REMOVE-SECOND"] },
  });
  expect(await (await checkoutQuote(owner)).json()).toMatchObject({
    result: {
      adjustments: { discount: 2000 },
      coupon: { code: "REMOVE-SECOND", discount: 2000 },
      coupons: [{ code: "REMOVE-SECOND", discount: 2000 }],
    },
  });

  await removeCoupon();
  expect(await (await op("tancommerceGetCart", { token: owner })).json()).toMatchObject({
    result: { items: [{ variantId: "sand" }], currency: "USD" },
  });
  const clearedQuote = z
    .object({ result: z.object({ adjustments: z.object({ discount: z.number() }) }) })
    .parse(await (await checkoutQuote(owner)).json()).result;
  expect(clearedQuote.adjustments.discount).toBe(0);
  expect(clearedQuote).not.toHaveProperty("coupon");
  expect(clearedQuote).not.toHaveProperty("coupons");
}, 30_000);

it("reads legacy checkout reservations with CMS's empty JSON default for coupon codes", () => {
  const reservation = readReservation({
    cartKey: "cart-owner",
    expiresAt: Date.now() + 60_000,
    couponCodes: {},
    quote: {
      version: "a".repeat(64),
      currency: "USD",
      subtotal: 1000,
      items: [{ variantId: "sand", quantity: 1 }],
    },
  });

  expect(reservation.couponCodes).toEqual([]);
});

it("disabling coupons rejects application and checkout but still allows removal", async () => {
  await writeVariant("sand", { priceCents: 10_000, inventory: 10 });
  await createCoupon("enabled-first", {
    code: "ENABLED-FIRST",
    discountType: "percent",
    amount: 1000,
  });
  await createCoupon("enabled-second", {
    code: "ENABLED-SECOND",
    discountType: "percent",
    amount: 500,
  });
  await setItem(owner, "sand", 1);
  await applyCoupon("ENABLED-FIRST");

  await commitDocument("store_settings", "coupon-enabled", {
    key: "coupon_enabled",
    valueJson: "no",
    published: false,
  });

  const rejectedApplication = await op("tancommerceApplyCoupon", {
    token: owner,
    method: "POST",
    input: { code: "ENABLED-SECOND" },
  });
  expect(rejectedApplication.status).toBe(409);
  expect(await (await op("tancommerceGetCart", { token: owner })).json()).toMatchObject({
    result: { couponCodes: ["ENABLED-FIRST"] },
  });
  expect((await checkoutQuote(owner)).status).toBe(409);

  await removeCoupon();
  expect(await (await checkoutQuote(owner)).json()).toMatchObject({
    result: { adjustments: { discount: 0 } },
  });
}, 30_000);

it("defaults coupons to enabled and binds reviewed quotes to the enablement setting revision", async () => {
  await writeVariant("sand", { priceCents: 10_000, inventory: 10 });
  await createCoupon("enabled-default", {
    code: "ENABLED-DEFAULT",
    discountType: "percent",
    amount: 1000,
  });
  await setItem(owner, "sand", 1);
  await applyCoupon("ENABLED-DEFAULT");

  const reviewedVersion = await getQuoteVersion(owner);
  const initialQuote = z
    .object({
      result: z.object({
        coupons: z.array(z.object({ couponEnabledPolicyRevision: z.number() })),
      }),
    })
    .parse(await (await checkoutQuote(owner)).json()).result;
  expect(initialQuote.coupons[0]?.couponEnabledPolicyRevision).toBe(0);

  await commitDocument("store_settings", "coupon-enabled", {
    key: "coupon_enabled",
    valueJson: "no",
    published: false,
  });
  await commitDocument("store_settings", "coupon-enabled", {
    key: "coupon_enabled",
    valueJson: "yes",
    published: false,
  });

  const currentQuote = z
    .object({
      result: z.object({
        version: z.hash("sha256"),
        coupons: z.array(z.object({ couponEnabledPolicyRevision: z.number() })),
      }),
    })
    .parse(await (await checkoutQuote(owner)).json()).result;
  expect(currentQuote.coupons[0]?.couponEnabledPolicyRevision).toBe(2);
  expect(currentQuote.version).not.toBe(reviewedVersion);
  expect((await confirm(owner, reviewedVersion, randomUUID())).status).toBe(409);
  const confirmation = await confirm(owner, currentQuote.version, randomUUID());
  expect(confirmation.status).toBe(200);
  const checkoutId = z
    .object({ result: z.object({ id: z.string() }) })
    .parse(await confirmation.json()).result.id;
  expect(
    readReservation((await getAs(context, { collection: "checkout_attempt", id: checkoutId }))?.doc)
      .quote.coupons?.[0]?.couponEnabledPolicyRevision,
  ).toBe(2);
}, 30_000);

it("rejects unsupported coupon enablement settings", async () => {
  await expect(
    commitDocument("store_settings", "coupon-enabled", {
      key: "coupon_enabled",
      valueJson: "sometimes",
      published: false,
    }),
  ).rejects.toThrow();
  expect(await getAs(context, { collection: "store_settings", id: "coupon-enabled" })).toBe(null);
});

it("checks restricted coupon billing email before creating a Stripe checkout", async () => {
  await writeVariant("sand", { priceCents: 10_000, inventory: 10 });
  await createCoupon("email-restricted", {
    code: "EMAIL-RESTRICTED",
    discountType: "percent",
    amount: 1000,
    allowedBillingEmails: ["VIP@example.com", "*@example.org"],
  });
  await setItem(owner, "sand", 1);
  await applyCoupon("EMAIL-RESTRICTED");
  const checkout = await confirmShopper(owner);
  const stripe = stripeFixture();

  const rejected = await op("tancommerceStartCheckout", {
    token: owner,
    method: "POST",
    input: { checkoutId: checkout.id, customerEmail: "other@example.net" },
  });
  expect(rejected.status).toBe(409);
  const rejection = await rejected.json();
  expect(rejection).toMatchObject({ error: { details: { reason: "COUPON_UNAVAILABLE" } } });
  expect(JSON.stringify(rejection)).not.toContain("VIP@example.com");
  expect(stripe.creates).toHaveLength(0);
  expect(
    (await getAs(context, { collection: "checkout_attempt", id: checkout.id }))?.doc,
  ).toMatchObject({ stripeIdempotencyKey: "", stripeSessionId: "" });

  const accepted = await op("tancommerceStartCheckout", {
    token: owner,
    method: "POST",
    input: { checkoutId: checkout.id, customerEmail: "PROMO@EXAMPLE.ORG" },
  });
  expect(accepted.status).toBe(200);
  expect(stripe.creates).toHaveLength(1);
  expect(stripe.creates[0]?.form.get("customer_email")).toBe("PROMO@EXAMPLE.ORG");
  const quote = await checkoutQuote(owner);
  const quoteBody = await quote.json();
  expect(JSON.stringify(quoteBody)).not.toContain("VIP@example.com");
  expect(JSON.stringify(quoteBody)).not.toContain("example.org");
}, 30_000);

it("rejects malformed coupon billing email patterns in CMS validation", async () => {
  await expect(
    commitDocument("coupon", "invalid-email-restriction", {
      code: "INVALID-EMAIL-RESTRICTION",
      status: "active",
      discountType: "percent",
      amount: 1000,
      allowedBillingEmails: [{ email: "not-an-email" }],
      published: false,
    }),
  ).rejects.toThrow("allowedBillingEmails");
  expect(await getAs(context, { collection: "coupon", id: "invalid-email-restriction" })).toBe(
    null,
  );
});
