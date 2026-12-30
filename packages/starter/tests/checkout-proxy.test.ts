import { expect, it, vi } from "vite-plus/test";
import { createCmsApiHandler } from "@tanstack/cms-api/http";
import { commitDocument, deleteDocument, getAs } from "@tanstack/cms-core/server";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { calculateCheckoutTax } from "tancommerce";
import { readCatalog } from "tancommerce/catalog";
import type { TanCommerceOptions } from "tancommerce";
import {
  createCmsPosCustomAmountResolver,
  createCmsCheckoutTaxResolver,
  createCmsCheckoutTaxResolvers,
  createCmsMinMaxOrderValueResolver,
} from "../src/checkout-server.ts";
import type { CmsCheckoutTaxResolverInput } from "../src/checkout-server.ts";
import { loadCatalogTaxPricePresentation } from "../src/catalog-tax-display.server.ts";
import { loadCheckoutTaxPresentation } from "../src/checkout-tax-display.server.ts";
import {
  addToCart,
  setCheckoutBillingDestination,
  setCheckoutDestination,
  setCheckoutShippingMethod,
} from "../src/checkout-host.ts";
import {
  cmsOperation,
  createCart,
  context,
  origin,
  setCheckoutAdjustmentsResolver,
  setCheckoutCouponPricingResolver,
} from "./checkout-host-fixture.ts";

it("returns unavailable before resolving shipping when there is no trusted destination", async () => {
  const resolveShippingAmount = vi.fn(() => 500);
  const resolver = createCmsCheckoutTaxResolver({
    priceBasis: "exclusive",
    resolveDestination: () => null,
    resolveShippingAmount,
  });

  const result = await resolver({
    request: new Request(origin),
    items: [],
    currency: "USD",
    subtotal: 0,
    shippingTaxClass: { mode: "inherit", classOrder: [] },
  });

  expect(result).toBeNull();
  expect(resolveShippingAmount).not.toHaveBeenCalled();
});

it("does not resolve host shipping for a virtual-only checkout", async () => {
  const resolveShippingAmount = vi.fn(() => 600);
  const resolver = createCmsCheckoutTaxResolver({
    priceBasis: "exclusive",
    resolveDestination: () => ({ country: "US" }),
    resolveShippingAmount,
  });

  const result = await resolver({
    request: new Request(origin),
    items: [
      {
        variantId: "virtual-service-variant",
        productId: "virtual-service",
        quantity: 1,
        unitAmount: 2300,
        currency: "USD",
        lineSubtotal: 2300,
        taxStatus: "none",
        taxClass: "",
        requiresShipping: false,
      },
    ],
    currency: "USD",
    subtotal: 2300,
    checkoutDestination: { country: "US" },
    shippingTaxClass: { mode: "inherit", classOrder: [] },
  });

  expect(resolveShippingAmount).not.toHaveBeenCalled();
  expect(result).toMatchObject({ shipping: 0, discount: 0, tax: 0 });
});

it("passes only shippable lines to the host shipping resolver", async () => {
  const resolveShippingAmount = vi.fn((_input: CmsCheckoutTaxResolverInput) => 600);
  const resolver = createCmsCheckoutTaxResolver({
    priceBasis: "exclusive",
    resolveDestination: () => ({ country: "US" }),
    resolveShippingAmount,
  });

  const result = await resolver({
    request: new Request(origin),
    items: [
      {
        variantId: "physical-variant",
        productId: "physical-product",
        quantity: 1,
        unitAmount: 5000,
        currency: "USD",
        lineSubtotal: 5000,
        taxStatus: "none",
        taxClass: "",
        requiresShipping: true,
      },
      {
        variantId: "virtual-service-variant",
        productId: "virtual-service",
        quantity: 1,
        unitAmount: 2300,
        currency: "USD",
        lineSubtotal: 2300,
        taxStatus: "none",
        taxClass: "",
        requiresShipping: false,
      },
    ],
    currency: "USD",
    subtotal: 7300,
    checkoutDestination: { country: "US" },
    shippingTaxClass: { mode: "inherit", classOrder: [] },
  });

  expect(resolveShippingAmount).toHaveBeenCalledOnce();
  expect(resolveShippingAmount.mock.calls[0]?.[0]?.items).toEqual([
    expect.objectContaining({ variantId: "physical-variant", requiresShipping: true }),
  ]);
  expect(result?.shipping).toBe(600);
});

it("selects the private billing tax basis and price-inclusion policy", async () => {
  await commitDocument("store_settings", "tax-calculation-based-on", {
    key: "tax_calculation_based_on",
    valueJson: "billing",
  });
  await commitDocument("store_settings", "prices-include-tax", {
    key: "prices_include_tax",
    valueJson: "yes",
  });
  await commitDocument("store_settings", "shop-tax-address", {
    key: "shop_tax_address",
    valueJson: '{"country":"US","region":"CA"}',
  });
  await commitDocument("tax_rate", "standard-us-ca", {
    name: "US California",
    country: "US",
    region: "CA",
    rateBps: 500,
    priority: 1,
    taxClass: "",
    shipping: true,
    published: true,
  });
  await commitDocument("tax_rate", "standard-ca-on", {
    name: "Canada Ontario",
    country: "CA",
    region: "ON",
    rateBps: 1200,
    priority: 1,
    taxClass: "",
    shipping: true,
    published: true,
  });

  const resolver = createCmsCheckoutTaxResolver({ resolveShippingAmount: () => 0 });
  const result = await resolver({
    request: new Request(origin),
    items: [
      {
        variantId: "mug-sand",
        productId: "mug",
        quantity: 1,
        unitAmount: 2300,
        currency: "USD",
        lineSubtotal: 2300,
        taxStatus: "taxable",
        taxClass: "",
      },
    ],
    currency: "USD",
    subtotal: 2300,
    checkoutDestination: { country: "US", region: "CA" },
    billingDestination: { country: "CA", region: "ON" },
    shippingTaxClass: { mode: "none" },
  });

  expect(result).toMatchObject({
    taxBreakdown: {
      priceBasis: "inclusive",
      lines: [
        {
          amount: 2300,
          baseTaxAmount: 110,
          netAmount: 2190,
          taxes: [{ rateId: "standard-ca-on", amount: 263 }],
          taxAmount: 263,
          grossAmount: 2453,
        },
      ],
      taxAmount: 263,
    },
    adjustmentVersion: expect.any(String),
  });
  expect(JSON.stringify(result)).not.toContain("Ontario");
});

it("applies private subtotal tax rounding and invalidates quotes when the setting changes", async () => {
  await commitDocument("store_settings", "tax-round-at-subtotal", {
    key: "tax_round_at_subtotal",
    valueJson: "yes",
  });
  await commitDocument("tax_rate", "standard-us-subtotal", {
    name: "US standard",
    country: "US",
    rateBps: 1000,
    priority: 1,
    taxClass: "",
    shipping: true,
    published: true,
  });
  const resolver = createCmsCheckoutTaxResolver({
    resolveDestination: () => ({ country: "US" }),
    priceBasis: "exclusive",
    resolveShippingAmount: () => 0,
  });
  const input = {
    request: new Request(origin),
    items: [
      {
        variantId: "first",
        productId: "product-first",
        quantity: 1,
        unitAmount: 3,
        currency: "USD",
        lineSubtotal: 3,
        taxStatus: "taxable" as const,
        taxClass: "",
      },
      {
        variantId: "second",
        productId: "product-second",
        quantity: 1,
        unitAmount: 3,
        currency: "USD",
        lineSubtotal: 3,
        taxStatus: "taxable" as const,
        taxClass: "",
      },
    ],
    currency: "USD",
    subtotal: 6,
    shippingTaxClass: { mode: "none" as const },
  };

  const subtotal = await resolver(input);
  expect(subtotal).toMatchObject({
    tax: 1,
    taxBreakdown: {
      lines: [{ taxAmount: 1 }, { taxAmount: 0 }],
      taxAmount: 1,
    },
  });

  await commitDocument("store_settings", "tax-round-at-subtotal", {
    key: "tax_round_at_subtotal",
    valueJson: "no",
  });
  const perLine = await resolver(input);
  expect(perLine).toMatchObject({
    tax: 0,
    taxBreakdown: {
      lines: [{ taxAmount: 0 }, { taxAmount: 0 }],
      taxAmount: 0,
    },
  });
  expect(perLine?.adjustmentVersion).not.toBe(subtotal?.adjustmentVersion);
});

it("requires the store tax address before resolving inclusive checkout prices", async () => {
  await commitDocument("store_settings", "prices-include-tax", {
    key: "prices_include_tax",
    valueJson: "yes",
  });
  const resolver = createCmsCheckoutTaxResolver({ resolveShippingAmount: () => 0 });

  await expect(
    resolver({
      request: new Request(origin),
      items: [],
      currency: "USD",
      subtotal: 0,
      checkoutDestination: { country: "FR" },
      shippingTaxClass: { mode: "none" },
    }),
  ).rejects.toMatchObject({
    code: "CONFLICT",
    details: { reason: "TAX_BASE_DESTINATION_REQUIRED" },
  });
});

it("requires billing location for billing tax and uses the configured shop base when selected", async () => {
  await commitDocument("store_settings", "tax-calculation-based-on", {
    key: "tax_calculation_based_on",
    valueJson: "billing",
  });
  await commitDocument("tax_rate", "standard-ca-base", {
    name: "Canada Ontario",
    country: "CA",
    region: "ON",
    rateBps: 1200,
    priority: 1,
    taxClass: "",
    shipping: true,
    published: true,
  });
  await commitDocument("tax_rate", "standard-us-ca", {
    name: "US California",
    country: "US",
    region: "CA",
    rateBps: 500,
    priority: 1,
    taxClass: "",
    shipping: true,
    published: true,
  });
  const resolver = createCmsCheckoutTaxResolver({ resolveShippingAmount: () => 0 });
  const input = {
    request: new Request(origin),
    items: [
      {
        variantId: "mug-sand",
        productId: "mug",
        quantity: 1,
        unitAmount: 2300,
        currency: "USD",
        lineSubtotal: 2300,
        taxStatus: "taxable" as const,
        taxClass: "",
      },
    ],
    currency: "USD",
    subtotal: 2300,
    checkoutDestination: { country: "US", region: "CA" },
    shippingTaxClass: { mode: "none" as const },
  };

  await expect(resolver(input)).rejects.toMatchObject({
    code: "CONFLICT",
    details: { reason: "TAX_BILLING_DESTINATION_REQUIRED" },
  });

  await commitDocument("store_settings", "tax-calculation-based-on", {
    key: "tax_calculation_based_on",
    valueJson: "shipping",
  });
  const shippingResult = await resolver({
    ...input,
    billingDestination: { country: "CA", region: "ON" },
  });
  expect(shippingResult).toMatchObject({
    taxBreakdown: { lines: [{ taxes: [{ rateId: "standard-us-ca" }] }] },
  });

  await commitDocument("store_settings", "tax-calculation-based-on", {
    key: "tax_calculation_based_on",
    valueJson: "base",
  });
  await commitDocument("store_settings", "shop-tax-address", {
    key: "shop_tax_address",
    valueJson: '{"country":"CA","region":"ON"}',
  });
  const baseResult = await resolver(input);
  expect(baseResult).toMatchObject({
    taxBreakdown: { lines: [{ taxes: [{ rateId: "standard-ca-base" }] }] },
  });
});

it("aggregates every validated coupon before calculating checkout tax", async () => {
  const resolver = createCmsCheckoutTaxResolver({
    priceBasis: "exclusive",
    resolveDestination: () => ({ country: "US", region: "CA" }),
    resolveShippingAmount: () => 0,
  });
  const result = await resolver({
    request: new Request(origin),
    items: [
      {
        variantId: "mug-sand",
        productId: "mug",
        quantity: 1,
        unitAmount: 10_000,
        currency: "USD",
        lineSubtotal: 10_000,
        taxStatus: "taxable",
        taxClass: "",
      },
    ],
    currency: "USD",
    subtotal: 10_000,
    shippingTaxClass: { mode: "none" },
    coupons: [
      {
        code: "FIRST10",
        discountType: "percent",
        discount: 1000,
        lineDiscounts: [{ variantId: "mug-sand", amount: 1000 }],
        ruleRevision: 1,
        freeShipping: false,
      },
      {
        code: "NEXT20",
        discountType: "percent",
        discount: 2000,
        lineDiscounts: [{ variantId: "mug-sand", amount: 2000 }],
        ruleRevision: 1,
        freeShipping: false,
      },
    ],
  });

  expect(result).toMatchObject({
    shipping: 0,
    discount: 0,
    tax: 0,
    taxBreakdown: {
      lines: [{ variantId: "mug-sand", amount: 7000, taxAmount: 0 }],
    },
  });
});

it("passes a host checkout tax resolver into the storefront CMS quote", async () => {
  setCheckoutAdjustmentsResolver(({ items, coupon, currency }) => {
    const breakdown = calculateCheckoutTax({
      items,
      ...(coupon ? { coupon } : null),
      taxClassSlugs: [],
      rates: [{ id: "us-ca-standard", country: "US", region: "CA", priority: 1, rateBps: 1000 }],
      destination: { country: "US", region: "CA" },
      priceBasis: "exclusive",
      shipping: { amount: 0, taxClass: { mode: "none" } },
    });
    expect(currency).toBe("USD");
    return { shipping: 0, discount: 0, tax: breakdown.taxAmount, taxBreakdown: breakdown };
  });

  const cookie = await createCart();
  const quote = await cmsOperation("tancommerceGetCheckoutQuote", {}, cookie);
  expect(quote.status).toBe(200);
  const quoteBody: unknown = await quote.json();
  expect(quoteBody).toMatchObject({
    result: {
      adjustments: {
        tax: 230,
        taxBreakdown: {
          lines: [
            {
              variantId: "sand",
              amount: 2300,
              taxAmount: 230,
              grossAmount: 2530,
              taxes: [{ rateId: "us-ca-standard", amount: 230 }],
            },
          ],
          shipping: { amount: 0, taxAmount: 0 },
          taxAmount: 230,
        },
      },
      payableAmount: 2530,
    },
  });
});

it("prices an inclusive cart from the shop base rate to the checkout destination", async () => {
  setCheckoutAdjustmentsResolver(({ items }) => {
    const breakdown = calculateCheckoutTax({
      items,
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
    return { shipping: 0, discount: 0, tax: breakdown.taxAmount, taxBreakdown: breakdown };
  });

  const cookie = await createCart();
  const quote = await cmsOperation("tancommerceGetCheckoutQuote", {}, cookie);
  expect(quote.status).toBe(200);
  const quoteBody: unknown = await quote.json();
  expect(quoteBody).not.toHaveProperty("result.adjustments.taxBreakdown.lines.0.taxStatus");
  expect(quoteBody).toMatchObject({
    result: {
      adjustments: {
        tax: 364,
        taxBreakdown: {
          priceBasis: "inclusive",
          lines: [
            {
              amount: 2300,
              baseTaxAmount: 383,
              netAmount: 1917,
              taxAmount: 364,
              grossAmount: 2281,
            },
          ],
        },
      },
      payableAmount: 2281,
    },
  });
});

it("uses host-verified tax exemption instead of a shopper-supplied claim", async () => {
  await commitDocument("store_settings", "prices-include-tax", {
    key: "prices_include_tax",
    valueJson: "yes",
  });
  await commitDocument("store_settings", "shop-tax-address", {
    key: "shop_tax_address",
    valueJson: '{"country":"GB"}',
  });
  await commitDocument("tax_rate", "uk-standard", {
    name: "United Kingdom standard",
    country: "GB",
    rateBps: 2000,
    priority: 1,
    taxClass: "",
    shipping: true,
    published: true,
  });
  await commitDocument("tax_rate", "fr-standard", {
    name: "France standard",
    country: "FR",
    rateBps: 1900,
    priority: 1,
    taxClass: "",
    shipping: true,
    published: true,
  });

  let hostVerifiedExemption = false;
  const resolveTaxExempt = vi.fn(() => hostVerifiedExemption);
  const resolver = createCmsCheckoutTaxResolver({
    resolveDestination: () => ({ country: "FR" }),
    priceBasis: "inclusive",
    resolveShippingAmount: () => 0,
    resolveTaxExempt,
  });
  const input = {
    request: new Request(origin, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ taxExempt: true }),
    }),
    items: [
      {
        variantId: "mug-sand",
        productId: "mug",
        quantity: 1,
        unitAmount: 2300,
        currency: "USD",
        lineSubtotal: 2300,
        taxStatus: "taxable" as const,
        taxClass: "",
      },
    ],
    currency: "USD",
    subtotal: 2300,
    shippingTaxClass: { mode: "none" as const },
  };

  const ordinary = await resolver(input);
  expect(ordinary).toMatchObject({
    taxBreakdown: {
      lines: [{ baseTaxAmount: 383, netAmount: 1917, taxAmount: 364, grossAmount: 2281 }],
      taxAmount: 364,
    },
  });

  hostVerifiedExemption = true;
  const exempt = await resolver({
    ...input,
    request: new Request(origin, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ taxExempt: false }),
    }),
  });
  expect(exempt).toMatchObject({
    tax: 0,
    taxBreakdown: {
      lines: [{ baseTaxAmount: 383, netAmount: 1917, taxes: [], taxAmount: 0, grossAmount: 1917 }],
      shipping: { taxAmount: 0, taxes: [] },
      taxAmount: 0,
    },
  });
  expect(exempt?.adjustmentVersion).not.toBe(ordinary?.adjustmentVersion);
  expect(resolveTaxExempt).toHaveBeenCalledTimes(2);

  await expect(
    resolver({
      ...input,
      coupons: [
        {
          code: "SAVE",
          discountType: "fixed_cart",
          discount: 100,
          lineDiscounts: [{ variantId: "mug-sand", amount: 100 }],
          ruleRevision: 1,
          freeShipping: false,
        },
      ],
    }),
  ).rejects.toMatchObject({
    code: "CONFLICT",
    details: { reason: "TAX_EXEMPT_COUPON_PRICING_REQUIRED" },
  });

  const unresolvedOptions: Parameters<typeof createCmsCheckoutTaxResolver>[0] = {
    resolveDestination: () => ({ country: "FR" }),
    priceBasis: "inclusive",
    resolveShippingAmount: () => 0,
  };
  Object.defineProperty(unresolvedOptions, "resolveTaxExempt", { value: () => undefined });
  const unresolved = createCmsCheckoutTaxResolver(unresolvedOptions);
  await expect(unresolved(input)).rejects.toMatchObject({
    code: "CONFLICT",
    details: { reason: "TAX_EXEMPTION_UNAVAILABLE" },
  });
});

it("validates and applies coupons to the tax-adjusted amount for an exempt inclusive price", async () => {
  await commitDocument("store_settings", "prices-include-tax", {
    key: "prices_include_tax",
    valueJson: "yes",
  });
  await commitDocument("store_settings", "shop-tax-address", {
    key: "shop_tax_address",
    valueJson: '{"country":"GB"}',
  });
  await commitDocument("tax_rate", "uk-standard", {
    name: "United Kingdom standard",
    country: "GB",
    rateBps: 2000,
    priority: 1,
    taxClass: "",
    shipping: true,
    published: true,
  });
  await commitDocument("product_variant", "sand", {
    product: "mug",
    priceCents: 2400,
    currency: "USD",
    inventory: 1,
    sku: "SAND",
    published: true,
  });
  await commitDocument("coupon", "exempt-ten-percent", {
    code: "EXEMPT10",
    status: "active",
    discountType: "percent",
    amount: 1000,
    published: false,
  });

  const taxResolvers = createCmsCheckoutTaxResolvers({
    resolveDestination: () => ({ country: "GB" }),
    priceBasis: "inclusive",
    resolveTaxExempt: () => true,
    resolveShippingAmount: () => 0,
  });
  setCheckoutCouponPricingResolver(taxResolvers.resolveCouponPricing);
  setCheckoutAdjustmentsResolver(taxResolvers.resolveAdjustments);

  const cookie = await createCart();
  const applied = await cmsOperation(
    "tancommerceApplyCoupon",
    { code: "EXEMPT10" },
    cookie,
    "POST",
  );
  expect(applied.status).toBe(200);

  const response = await cmsOperation("tancommerceGetCheckoutQuote", {}, cookie);
  const quoteResponse: unknown = await response.json();
  expect(response.status, JSON.stringify(quoteResponse)).toBe(200);
  expect(quoteResponse).toMatchObject({
    result: {
      subtotal: 2400,
      adjustments: {
        discount: 200,
        tax: 0,
        taxBreakdown: {
          priceBasis: "inclusive",
          lines: [
            {
              variantId: "sand",
              amount: 2200,
              baseTaxAmount: 400,
              netAmount: 1800,
              taxAmount: 0,
              grossAmount: 1800,
            },
          ],
        },
      },
      payableAmount: 1800,
      coupon: {
        discount: 200,
        lineDiscounts: [{ variantId: "sand", amount: 200 }],
      },
    },
  });
}, 30_000);

it("rejects a coupon quote when host tax exemption changes during pricing", async () => {
  await commitDocument("store_settings", "prices-include-tax", {
    key: "prices_include_tax",
    valueJson: "yes",
  });
  await commitDocument("store_settings", "shop-tax-address", {
    key: "shop_tax_address",
    valueJson: '{"country":"GB"}',
  });
  await commitDocument("tax_rate", "uk-standard", {
    name: "United Kingdom standard",
    country: "GB",
    rateBps: 2000,
    priority: 1,
    taxClass: "",
    shipping: true,
    published: true,
  });
  await commitDocument("product_variant", "sand", {
    product: "mug",
    priceCents: 2400,
    currency: "USD",
    inventory: 1,
    sku: "SAND",
    published: true,
  });
  await commitDocument("coupon", "exempt-ten-percent", {
    code: "EXEMPT10",
    status: "active",
    discountType: "percent",
    amount: 1000,
    published: false,
  });

  let exemptionResolution = 0;
  const taxResolvers = createCmsCheckoutTaxResolvers({
    resolveDestination: () => ({ country: "GB" }),
    priceBasis: "inclusive",
    resolveTaxExempt: () => exemptionResolution++ >= 2,
    resolveShippingAmount: () => 0,
  });
  setCheckoutCouponPricingResolver(taxResolvers.resolveCouponPricing);
  setCheckoutAdjustmentsResolver(taxResolvers.resolveAdjustments);

  const cookie = await createCart();
  const applied = await cmsOperation(
    "tancommerceApplyCoupon",
    { code: "EXEMPT10" },
    cookie,
    "POST",
  );
  expect(applied.status).toBe(200);

  const response = await cmsOperation("tancommerceGetCheckoutQuote", {}, cookie);
  const responseBody: unknown = await response.json();
  expect(response.status, JSON.stringify(responseBody)).toBe(409);
  expect(responseBody).toMatchObject({
    error: { details: { reason: "COUPON_PRICING_CHANGED" } },
  });
}, 30_000);

it("rejects the reviewed quote when the host-verified exemption changes", async () => {
  await commitDocument("store_settings", "prices-include-tax", {
    key: "prices_include_tax",
    valueJson: "yes",
  });
  await commitDocument("store_settings", "shop-tax-address", {
    key: "shop_tax_address",
    valueJson: '{"country":"GB"}',
  });
  await commitDocument("tax_rate", "uk-standard", {
    name: "United Kingdom standard",
    country: "GB",
    rateBps: 2000,
    priority: 1,
    taxClass: "",
    shipping: true,
    published: true,
  });
  await commitDocument("tax_rate", "fr-standard", {
    name: "France standard",
    country: "FR",
    rateBps: 1900,
    priority: 1,
    taxClass: "",
    shipping: true,
    published: true,
  });

  let hostVerifiedExemption = false;
  setCheckoutAdjustmentsResolver(
    createCmsCheckoutTaxResolver({
      resolveDestination: () => ({ country: "FR" }),
      priceBasis: "inclusive",
      resolveShippingAmount: () => 0,
      resolveTaxExempt: () => hostVerifiedExemption,
    }),
  );
  const cookie = await createCart();
  const reviewed = await cmsOperation("tancommerceGetCheckoutQuote", {}, cookie);
  const reviewedBody: unknown = await reviewed.json();
  expect(reviewedBody).toMatchObject({ result: { payableAmount: 2281 } });

  hostVerifiedExemption = true;
  const current = await cmsOperation("tancommerceGetCheckoutQuote", {}, cookie);
  const currentBody: unknown = await current.json();
  expect(currentBody).toMatchObject({
    result: {
      payableAmount: 1917,
      adjustments: { tax: 0, taxBreakdown: { lines: [{ baseTaxAmount: 383, grossAmount: 1917 }] } },
    },
  });
  expect(JSON.stringify(currentBody)).not.toContain("tax-exempt-yes");

  const reviewedVersion = z
    .object({ result: z.object({ version: z.string() }) })
    .parse(reviewedBody).result.version;
  const confirmation = await cmsOperation(
    "tancommerceConfirmCheckout",
    { quoteVersion: reviewedVersion, requestId: randomUUID() },
    cookie,
    "POST",
  );
  expect(confirmation.status).toBe(409);
  expect(await confirmation.json()).toMatchObject({
    error: { details: { reason: "QUOTE_CHANGED" } },
  });

  const currentVersion = z.object({ result: z.object({ version: z.string() }) }).parse(currentBody)
    .result.version;
  const accepted = await cmsOperation(
    "tancommerceConfirmCheckout",
    { quoteVersion: currentVersion, requestId: randomUUID() },
    cookie,
    "POST",
  );
  expect(accepted.status).toBe(200);
  const acceptedId = z.object({ result: z.object({ id: z.string() }) }).parse(await accepted.json())
    .result.id;
  const attempt = await getAs(context, { collection: "checkout_attempt", id: acceptedId });
  expect(attempt?.doc).toMatchObject({
    quote: {
      adjustments: {
        tax: 0,
        taxBreakdown: { lines: [{ baseTaxAmount: 383, grossAmount: 1917 }] },
      },
      payableAmount: 1917,
    },
  });
});

it("rejects an inclusive tax breakdown whose base-tax removal does not reconcile", async () => {
  setCheckoutAdjustmentsResolver(({ items }) => {
    const breakdown = calculateCheckoutTax({
      items,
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
    const invalidBreakdown = {
      ...breakdown,
      lines: breakdown.lines.map((line) => ({ ...line, baseTaxAmount: 0 })),
    };
    return {
      shipping: 0,
      discount: 0,
      tax: breakdown.taxAmount,
      taxBreakdown: invalidBreakdown,
    };
  });

  const cookie = await createCart();
  const quote = await cmsOperation("tancommerceGetCheckoutQuote", {}, cookie);

  expect(quote.status).toBe(409);
  expect(await quote.json()).toMatchObject({
    error: { details: { reason: "TAX_BREAKDOWN_INVALID" } },
  });
});

it("shows base-adjusted inclusive prices in the catalog and checkout presentation", async () => {
  await commitDocument("store_settings", "tax-calculation-based-on", {
    key: "tax_calculation_based_on",
    valueJson: "shipping",
  });
  await commitDocument("store_settings", "prices-include-tax", {
    key: "prices_include_tax",
    valueJson: "yes",
  });
  await commitDocument("store_settings", "shop-tax-address", {
    key: "shop_tax_address",
    valueJson: '{"country":"GB"}',
  });
  await commitDocument("tax_rate", "uk-standard", {
    name: "United Kingdom standard",
    country: "GB",
    rateBps: 2000,
    priority: 1,
    taxClass: "",
    shipping: true,
    published: true,
  });
  await commitDocument("tax_rate", "fr-standard", {
    name: "France standard",
    country: "FR",
    rateBps: 1900,
    priority: 1,
    taxClass: "",
    shipping: true,
    published: true,
  });

  const cookie = await createCart();
  const destinationResponse = await setCheckoutDestination(
    new Request(origin + "/checkout/destination", {
      method: "POST",
      headers: { origin, cookie, "content-type": "application/json" },
    }),
    { country: "FR" },
  );
  expect(destinationResponse.status).toBe(200);
  await commitDocument("store_settings", "price-display-suffix", {
    key: "price_display_suffix",
    valueJson: "{price_including_tax} incl / {price_excluding_tax} excl",
  });
  const catalog = await loadCatalogTaxPricePresentation(
    new Request(origin + "/products", { headers: { cookie } }),
    await readCatalog(),
  );

  expect(catalog.taxDisplayUnavailable).toBe(false);
  expect(catalog.priceDisplaySuffix).toBe("");
  expect(catalog.products[0]?.variants[0]?.price.amount).toBe(2281);
  expect(catalog.products[0]?.variants[0]?.taxPriceSuffix).toEqual({
    template: "{price_including_tax} incl / {price_excluding_tax} excl",
    includingTax: { currency: "USD", amount: 2281 },
    excludingTax: { currency: "USD", amount: 1917 },
  });

  const breakdown = calculateCheckoutTax({
    items: [{ variantId: "sand", lineSubtotal: 2300, taxStatus: "taxable", taxClass: "" }],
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
  const checkout = await loadCheckoutTaxPresentation({
    total: breakdown.taxAmount,
    totalDiscount: 0,
    items: [{ variantId: "sand", productId: "mug", unitAmount: 2300, quantity: 1, discount: 0 }],
    shippingAmount: 0,
    shippingDestination: { country: "FR" },
    breakdown,
  });

  expect(checkout.taxDisplayUnavailable).toBe(false);
  expect(checkout.priceDisplaySuffix).toBe("");
  expect(checkout.displayOriginalLineAmounts.sand).toBe(2281);
  expect(checkout.displayLineAmounts.sand).toBe(2281);
  expect(checkout.displaySubtotal).toBe(2281);

  const checkoutWithoutProductIdentity = await loadCheckoutTaxPresentation({
    total: breakdown.taxAmount,
    totalDiscount: 0,
    items: [{ variantId: "sand", unitAmount: 2300, quantity: 1, discount: 0 }],
    shippingAmount: 0,
    shippingDestination: { country: "FR" },
    breakdown,
  });
  expect(checkoutWithoutProductIdentity.taxDisplayUnavailable).toBe(true);
});

it("calculates taxable shipping from published CMS rates through the starter host", async () => {
  await commitDocument("product", "mug", {
    title: "Mug",
    taxClass: "reduced-rate",
    published: true,
  });
  await commitDocument("tax_class", "reduced-rate", {
    name: "Reduced rate",
    slug: "reduced-rate",
    order: 0,
    published: true,
  });
  await commitDocument("tax_rate", "standard-ca", {
    name: "California standard",
    country: "US",
    region: "CA",
    rateBps: 1000,
    priority: 1,
    taxClass: "",
    shipping: true,
    published: true,
  });
  await commitDocument("tax_rate", "reduced-ca", {
    name: "California reduced",
    country: "US",
    region: "CA",
    rateBps: 500,
    priority: 1,
    taxClass: "reduced-rate",
    shipping: true,
    published: true,
  });
  await commitDocument("shipping_zone", "united-states", {
    name: "United States",
    order: 0,
    locations: [{ type: "country", countryCode: "US" }],
    postcodes: [],
    published: false,
  });
  await commitDocument("shipping_method", "ground", {
    name: "Ground delivery",
    zone: "united-states",
    type: "flat",
    taxStatus: "taxable",
    flatRateAmountMinor: 500,
    flatRateCurrency: "USD",
    enabled: true,
    published: false,
  });

  const resolver = vi.fn(
    createCmsCheckoutTaxResolver({
      priceBasis: "exclusive",
      resolveDestination: ({ checkoutDestination }) => checkoutDestination ?? null,
      resolveShippingAmount: async ({ shippingMethodId }, storage) => {
        const method = shippingMethodId
          ? await storage.getDocument("shipping_method", shippingMethodId)
          : null;
        if (shippingMethodId && (!method || method.deletedAt)) {
          return null;
        }
        return method
          ? z.object({ flatRateAmountMinor: z.int().nonnegative().safe() }).parse(method.doc)
              .flatRateAmountMinor
          : 0;
      },
    }),
  );
  setCheckoutAdjustmentsResolver(resolver);

  const cookie = await createCart();
  const destination = { country: "US", region: "CA" };
  const destinationResponse = await setCheckoutDestination(
    new Request(origin + "/checkout/destination", {
      method: "POST",
      headers: { origin, cookie, "content-type": "application/json" },
    }),
    destination,
  );
  expect(destinationResponse.status).toBe(200);

  const selectionResponse = await setCheckoutShippingMethod(
    new Request(origin + "/checkout/shipping", {
      method: "POST",
      headers: { origin, cookie, "content-type": "application/json" },
    }),
    "ground",
  );
  expect(selectionResponse.status).toBe(200);

  const quote = await cmsOperation("tancommerceGetCheckoutQuote", {}, cookie);
  expect(quote.status).toBe(200);
  expect(await quote.json()).toMatchObject({
    result: {
      adjustments: {
        shipping: 500,
        tax: 140,
        taxBreakdown: {
          lines: [
            {
              variantId: "sand",
              taxClass: "reduced-rate",
              amount: 2300,
              taxAmount: 115,
              taxes: [{ rateId: "reduced-ca", amount: 115 }],
            },
          ],
          shipping: {
            taxClass: "reduced-rate",
            amount: 500,
            taxAmount: 25,
            taxes: [{ rateId: "reduced-ca", amount: 25 }],
          },
          taxAmount: 140,
        },
      },
      payableAmount: 2940,
    },
  });
  expect(resolver).toHaveBeenLastCalledWith(
    expect.objectContaining({
      checkoutDestination: destination,
      shippingMethodId: "ground",
      shippingMethodTaxStatus: "taxable",
      shippingTaxClass: { mode: "inherit", classOrder: ["reduced-rate"] },
    }),
  );

  await commitDocument("shipping_method", "ground", {
    name: "Ground delivery",
    zone: "united-states",
    type: "flat",
    taxStatus: "none",
    flatRateAmountMinor: 500,
    flatRateCurrency: "USD",
    enabled: true,
    published: false,
  });
  const untaxedShippingQuote = await cmsOperation("tancommerceGetCheckoutQuote", {}, cookie);
  expect(untaxedShippingQuote.status).toBe(200);
  expect(await untaxedShippingQuote.json()).toMatchObject({
    result: {
      adjustments: {
        shipping: 500,
        tax: 115,
        taxBreakdown: {
          shipping: { taxClass: null, amount: 500, taxAmount: 0, taxes: [] },
          taxAmount: 115,
        },
      },
      payableAmount: 2915,
    },
  });
  expect(resolver).toHaveBeenLastCalledWith(
    expect.objectContaining({
      shippingMethodId: "ground",
      shippingMethodTaxStatus: "none",
      shippingTaxClass: { mode: "inherit", classOrder: ["reduced-rate"] },
    }),
  );
});

it("stops applying retained rate records after a tax class is removed", async () => {
  await commitDocument("tax_class", "retired-rate-class", {
    name: "Retired rate",
    slug: "retired-rate",
    published: true,
  });
  await commitDocument("tax_rate", "retired-us-rate", {
    name: "Retired rate row",
    country: "US",
    region: "CA",
    rateBps: 2000,
    priority: 1,
    taxClass: "retired-rate",
    shipping: true,
    published: true,
  });
  await deleteDocument("tax_class", "retired-rate-class");
  const resolver = createCmsCheckoutTaxResolver({
    priceBasis: "exclusive",
    resolveDestination: () => ({ country: "US", region: "CA" }),
    resolveShippingAmount: () => 500,
  });

  const result = await resolver({
    request: new Request(origin),
    items: [
      {
        variantId: "retired-item",
        productId: "retired-product",
        quantity: 1,
        unitAmount: 1000,
        currency: "USD",
        lineSubtotal: 1000,
        taxStatus: "taxable",
        taxClass: "retired-rate",
      },
    ],
    currency: "USD",
    subtotal: 1000,
    shippingTaxClass: { mode: "class", slug: "retired-rate" },
  });

  expect(result?.taxBreakdown).toMatchObject({
    lines: [{ taxClass: "retired-rate", taxes: [], taxAmount: 0 }],
    shipping: { taxClass: "retired-rate", taxes: [], taxAmount: 0 },
    taxAmount: 0,
  });
});

it("keeps storefront prices available after a product tax class is removed", async () => {
  await commitDocument("store_settings", "tax-calculation-based-on", {
    key: "tax_calculation_based_on",
    valueJson: "base",
  });
  await commitDocument("store_settings", "prices-include-tax", {
    key: "prices_include_tax",
    valueJson: "no",
  });
  await commitDocument("store_settings", "tax-display-shop", {
    key: "tax_display_shop",
    valueJson: "inclusive",
  });
  await commitDocument("store_settings", "shop-tax-address", {
    key: "shop_tax_address",
    valueJson: '{"country":"US","region":"CA"}',
  });
  await commitDocument("product", "mug", {
    title: "Mug",
    taxClass: "retired-rate",
    published: true,
  });
  await commitDocument("tax_class", "retired-rate-class", {
    name: "Retired rate",
    slug: "retired-rate",
    published: true,
  });
  await commitDocument("tax_rate", "retired-us-rate", {
    name: "Retired rate row",
    country: "US",
    region: "CA",
    rateBps: 2000,
    priority: 1,
    taxClass: "retired-rate",
    shipping: true,
    published: true,
  });
  await deleteDocument("tax_class", "retired-rate-class");

  const catalog = await loadCatalogTaxPricePresentation(
    new Request(origin + "/products"),
    await readCatalog(),
  );

  expect(catalog.taxDisplayUnavailable).toBe(false);
  expect(catalog.products[0]?.variants[0]?.price.amount).toBe(2300);
});

it("fails closed when the host checkout adjustment resolver is unavailable", async () => {
  setCheckoutAdjustmentsResolver(() => null);
  const cookie = await createCart();
  const quote = await cmsOperation("tancommerceGetCheckoutQuote", {}, cookie);

  expect(quote.status).toBe(409);
  expect(await quote.json()).toMatchObject({
    error: { details: { reason: "ADJUSTMENTS_UNAVAILABLE" } },
  });
});

it("adds an item through a proxy using the public storefront origin", async () => {
  const response = await addToCart(
    new Request("http://container/checkout/cart", {
      method: "POST",
      headers: { origin },
      body: new URLSearchParams({ variantId: "sand" }),
    }),
  );
  expect(response.status).toBe(303);
  expect(response.headers.get("set-cookie")).toContain("; Secure");
}, 30_000);

it("saves the private shopper destination through the same-origin CMS operation", async () => {
  const cookie = await createCart();
  const destination = {
    country: "US",
    region: "CA",
    postcode: "94103",
    city: "San Francisco",
  };
  const resolveCheckoutAdjustments = vi.fn(() => ({ shipping: 0, discount: 0, tax: 0 }));
  setCheckoutAdjustmentsResolver(resolveCheckoutAdjustments);
  const response = await setCheckoutDestination(
    new Request(origin + "/checkout/destination", {
      method: "POST",
      headers: { origin, cookie, "content-type": "application/json" },
    }),
    destination,
  );
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ result: { checkoutDestination: destination } });

  const quote = await cmsOperation("tancommerceGetCheckoutQuote", {}, cookie);
  expect(quote.status).toBe(200);
  expect(resolveCheckoutAdjustments).toHaveBeenLastCalledWith(
    expect.objectContaining({ checkoutDestination: destination }),
  );

  const rejected = await setCheckoutDestination(
    new Request(origin + "/checkout/destination", {
      method: "POST",
      headers: { origin: "https://untrusted.example", cookie, "content-type": "application/json" },
    }),
    { country: "GB" },
  );
  expect(rejected.status).toBe(403);
}, 30_000);

it("saves a separate same-origin billing tax location without exposing it in the quote", async () => {
  const cookie = await createCart();
  const destination = { country: "CA", region: "ON", postcode: "M5V 2T6", city: "Toronto" };
  const resolveCheckoutAdjustments = vi.fn(() => ({
    shipping: 0,
    discount: 0,
    tax: 0,
    adjustmentVersion: "billing-policy-1",
  }));
  setCheckoutAdjustmentsResolver(resolveCheckoutAdjustments);
  const response = await setCheckoutBillingDestination(
    new Request(origin + "/checkout/billing", {
      method: "POST",
      headers: { origin, cookie, "content-type": "application/json" },
    }),
    destination,
  );

  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ result: { billingDestination: destination } });
  const quote = await cmsOperation("tancommerceGetCheckoutQuote", {}, cookie);
  expect(quote.status).toBe(200);
  expect(resolveCheckoutAdjustments).toHaveBeenLastCalledWith(
    expect.objectContaining({ billingDestination: destination }),
  );
  expect(JSON.stringify(await quote.json())).not.toContain("Toronto");

  const rejected = await setCheckoutBillingDestination(
    new Request(origin + "/checkout/billing", {
      method: "POST",
      headers: { origin: "https://untrusted.example", cookie, "content-type": "application/json" },
    }),
    { country: "US" },
  );
  expect(rejected.status).toBe(403);
}, 30_000);

it("stores a same-origin shipping choice and passes it to trusted server pricing", async () => {
  vi.stubEnv("TANCOMMERCE_CHECKOUT_DESTINATION_INPUT", "true");
  const cookie = await createCart();
  await commitDocument("shipping_zone", "united-states", {
    name: "United States",
    order: 0,
    locations: [{ type: "country", countryCode: "US" }],
    postcodes: [],
    published: false,
  });
  await commitDocument("shipping_method", "standard", {
    name: "Standard delivery",
    zone: "united-states",
    type: "flat",
    flatRateAmountMinor: 850,
    flatRateCurrency: "USD",
    enabled: true,
    published: false,
  });
  await cmsOperation(
    "tancommerceSetCheckoutDestination",
    { destination: { country: "US" } },
    cookie,
    "POST",
  );
  const resolveCheckoutAdjustments = vi.fn(
    (
      input: Parameters<
        NonNullable<NonNullable<TanCommerceOptions["stripeCheckout"]>["resolveAdjustments"]>
      >[0],
    ) => ({
      shipping: 850,
      discount: 0,
      tax: 0,
      shippingMethodId: input.shippingMethodId,
    }),
  );
  setCheckoutAdjustmentsResolver(resolveCheckoutAdjustments);

  const selected = await setCheckoutShippingMethod(
    new Request(origin + "/checkout/shipping", {
      method: "POST",
      headers: { origin, cookie, "content-type": "application/json" },
    }),
    "standard",
  );
  expect(selected.status).toBe(200);
  expect(await selected.json()).toMatchObject({ result: { shippingMethodId: "standard" } });
  const quote = await cmsOperation("tancommerceGetCheckoutQuote", {}, cookie);
  expect(quote.status).toBe(200);
  expect(resolveCheckoutAdjustments).toHaveBeenLastCalledWith(
    expect.objectContaining({ shippingMethodId: "standard" }),
  );
  expect(await quote.json()).toMatchObject({
    result: { adjustments: { shipping: 850, shippingMethodId: "standard" } },
  });

  const rejected = await setCheckoutShippingMethod(
    new Request(origin + "/checkout/shipping", {
      method: "POST",
      headers: {
        origin: "https://untrusted.example",
        cookie,
        "content-type": "application/json",
      },
    }),
    "standard",
  );
  expect(rejected.status).toBe(403);
}, 30_000);

it("allows the public origin to reach CMS checkout operations behind the proxy", async () => {
  const cookie = await createCart();
  const quote = z
    .object({ result: z.object({ version: z.string() }) })
    .parse(await (await cmsOperation("tancommerceGetCheckoutQuote", {}, cookie)).json());
  const response = await createCmsApiHandler()(
    new Request("http://container/api/cms/v1/ops/tancommerceConfirmCheckout", {
      method: "POST",
      headers: { origin, cookie, "content-type": "application/json" },
      body: JSON.stringify({ quoteVersion: quote.result.version, requestId: randomUUID() }),
    }),
  );
  expect(response.status).toBe(200);
  const rejected = await createCmsApiHandler()(
    new Request("http://container/api/cms/v1/ops/tancommerceConfirmCheckout", {
      method: "POST",
      headers: { origin: "https://untrusted.example", cookie, "content-type": "application/json" },
      body: JSON.stringify({ quoteVersion: quote.result.version, requestId: randomUUID() }),
    }),
  );
  expect(rejected.status).toBe(403);
}, 30_000);

it("uses the CMS checkout tax policy for Min/Max values before coupons and shipping", async () => {
  await commitDocument("store_settings", "tax-calculation-based-on", {
    key: "tax_calculation_based_on",
    valueJson: "billing",
  });
  await commitDocument("store_settings", "shop-tax-address", {
    key: "shop_tax_address",
    valueJson: '{"country":"US","region":"CA"}',
  });
  for (const [id, country, region, rateBps] of [
    ["us", "US", "CA", 500],
    ["ca", "CA", "ON", 1200],
  ] as const) {
    await commitDocument("tax_rate", id, {
      name: id,
      country,
      region,
      rateBps,
      priority: 1,
      taxClass: "",
      published: true,
    });
  }
  const resolve = createCmsMinMaxOrderValueResolver({ priceBasis: "exclusive" });
  const input = {
    request: new Request(origin),
    items: [
      { variantId: "sand", productId: "mug", quantity: 1, unitAmount: 2300, currency: "USD" },
    ],
  };
  expect(await resolve({ ...input, stage: "cart" })).toEqual([
    { variantId: "sand", amount: 2415, currency: "USD" },
  ]);
  expect(
    await resolve({
      ...input,
      stage: "checkout",
      billingDestination: { country: "CA", region: "ON" },
    }),
  ).toEqual([{ variantId: "sand", amount: 2576, currency: "USD" }]);
  const exempt = createCmsMinMaxOrderValueResolver({
    priceBasis: "exclusive",
    resolveTaxExempt: () => true,
  });
  expect(
    await exempt({
      ...input,
      stage: "checkout",
      billingDestination: { country: "CA", region: "ON" },
    }),
  ).toEqual([{ variantId: "sand", amount: 2300, currency: "USD" }]);
}, 30_000);

it("uses entered prices without tax or location when the store tax switch is off", async () => {
  await commitDocument("store_settings", "tax-enabled", {
    key: "tax_enabled",
    valueJson: "no",
    published: false,
  });
  await commitDocument("store_settings", "prices-include-tax", {
    key: "prices_include_tax",
    valueJson: "yes",
    published: false,
  });
  await commitDocument("store_settings", "tax-calculation-based-on", {
    key: "tax_calculation_based_on",
    valueJson: "base",
    published: false,
  });
  await commitDocument("store_settings", "price-display-suffix", {
    key: "price_display_suffix",
    valueJson: " including tax",
    published: false,
  });
  const resolveDestination = vi.fn(() => null);
  const resolveTaxExempt = vi.fn(() => false);
  const resolveShippingAmount = vi.fn(() => 500);
  const resolvers = createCmsCheckoutTaxResolvers({
    resolveDestination,
    resolveTaxExempt,
    resolveShippingAmount,
  });
  const input: CmsCheckoutTaxResolverInput = {
    request: new Request(origin),
    items: [
      {
        variantId: "sand",
        productId: "mug",
        quantity: 1,
        unitAmount: 2400,
        currency: "USD",
        lineSubtotal: 2400,
        taxStatus: "taxable",
        taxClass: "",
        requiresShipping: true,
      },
    ],
    currency: "USD",
    subtotal: 2400,
    shippingTaxClass: { mode: "inherit", classOrder: [] },
  };
  const pricing = await resolvers.resolveCouponPricing(input);
  expect(pricing).toMatchObject({ lineSubtotals: [{ variantId: "sand", lineSubtotal: 2400 }] });
  expect(
    await resolvers.resolveAdjustments({ ...input, couponPricing: pricing ?? undefined }),
  ).toMatchObject({
    shipping: 500,
    discount: 0,
    tax: 0,
  });
  expect(resolveDestination).not.toHaveBeenCalled();
  expect(resolveTaxExempt).not.toHaveBeenCalled();
  expect(resolveShippingAmount).toHaveBeenCalledOnce();
  await expect(
    resolvers.resolveAdjustments({
      ...input,
      couponPricing: {
        lineSubtotals: [{ variantId: "sand", lineSubtotal: 2400 }],
        version: "stale",
      },
    }),
  ).rejects.toMatchObject({ details: { reason: "COUPON_PRICING_CHANGED" } });
  const display = await loadCheckoutTaxPresentation({
    total: 0,
    totalDiscount: 0,
    items: [{ variantId: "sand", unitAmount: 2400, quantity: 1, discount: 0 }],
    shippingAmount: 500,
  });
  expect(display.priceDisplaySuffix).toBe("");
  const products = await readCatalog();
  const catalog = await loadCatalogTaxPricePresentation(
    new Request(origin + "/products"),
    products,
  );
  expect(catalog.products).toEqual(products);
  expect(catalog.priceDisplaySuffix).toBe("");
  expect(catalog.taxDisplayUnavailable).toBe(false);
});

it("resolves POS custom amount tax from the published destination rates", async () => {
  await commitDocument("tax_rate", "pos-us", {
    name: "US",
    country: "US",
    rateBps: 1000,
    priority: 1,
    taxClass: "",
    published: true,
  });
  await commitDocument("tax_rate", "pos-ca", {
    name: "Canada",
    country: "CA",
    rateBps: 1500,
    priority: 1,
    taxClass: "",
    published: true,
  });
  const resolve = createCmsPosCustomAmountResolver({ taxClass: "" });
  const input = {
    request: new Request(origin),
    session: { isAuthenticated: false, isAdmin: false, user: null, role: null, permissions: [] },
    locationId: "store-us",
    destination: { country: "US" },
    currency: "USD",
    charges: [{ amount: 1000, taxable: true }],
  };
  expect(await resolve(input)).toMatchObject({
    charges: [{ taxClass: "", taxes: [{ rateId: "pos-us", amount: 100 }] }],
  });
  expect(await resolve({ ...input, destination: { country: "CA" } })).toMatchObject({
    charges: [{ taxClass: "", taxes: [{ rateId: "pos-ca", amount: 150 }] }],
  });
  expect(await resolve({ ...input, charges: [{ amount: 1000, taxable: false }] })).toEqual({
    charges: [{ taxClass: null, taxes: [] }],
    version: "non-taxable",
  });
  await commitDocument("store_settings", "tax-round-at-subtotal", {
    key: "tax_round_at_subtotal",
    valueJson: "yes",
  });
  const rounded = await resolve({
    ...input,
    charges: [
      { amount: 5, taxable: true },
      { amount: 5, taxable: true },
    ],
  });
  expect(
    rounded?.charges.flatMap(({ taxes }) => taxes).reduce((sum, tax) => sum + tax.amount, 0),
  ).toBe(1);
  const hostFee = {
    id: "service-fee",
    name: "Service fee",
    amount: 5,
    taxable: true,
    taxClass: "",
    taxes: [{ rateId: "pos-us", amount: 1 }],
    taxAmount: 1,
    grossAmount: 6,
  };
  const joint = await resolve({
    ...input,
    charges: [{ amount: 5, taxable: true }],
    hostFees: [hostFee],
  });
  expect(joint).toMatchObject({
    charges: [{ taxClass: "", taxes: [{ rateId: "pos-us", amount: 0 }] }],
    hostFeeTaxes: [{ id: "service-fee", taxes: [{ rateId: "pos-us", amount: 1 }] }],
  });
  const shifted = await resolve({
    ...input,
    charges: [{ amount: 5, taxable: true }],
    hostFees: [
      { ...hostFee, amount: 4, grossAmount: 5 },
      {
        ...hostFee,
        id: "second-fee",
        amount: 4,
        taxAmount: 0,
        grossAmount: 4,
        taxes: [{ rateId: "pos-us", amount: 0 }],
      },
    ],
  });
  expect(shifted).toMatchObject({
    charges: [{ taxes: [{ rateId: "pos-us", amount: 1 }] }],
    hostFeeTaxes: [
      { id: "service-fee", taxes: [{ rateId: "pos-us", amount: 0 }] },
      { id: "second-fee", taxes: [{ rateId: "pos-us", amount: 0 }] },
    ],
  });
  expect(
    await resolve({
      ...input,
      charges: [{ amount: 5, taxable: true }],
      hostFees: [
        { ...hostFee, taxes: [{ rateId: "pos-us", amount: 2 }], taxAmount: 2, grossAmount: 7 },
      ],
    }),
  ).toBeNull();
});
