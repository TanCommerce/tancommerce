import { commitDocument, getAs, systemContext } from "@tanstack/cms-core/server";
import { expect, it, vi } from "vite-plus/test";
import { getCheckoutQuote } from "../src/checkout-quote.ts";
import { loadCatalogSelection } from "../src/cart-store.ts";
import { origin, op, owner, setItem, variant } from "./checkout-fixture.ts";

async function createShippingRate(cost: { amount?: number; expression?: string } = {}) {
  await commitDocument("shipping_zone", "virtual-shipping-zone", {
    name: "United States",
    order: 0,
    locations: [{ type: "country", countryCode: "US" }],
    postcodes: [],
    published: false,
  });
  await commitDocument("shipping_method", "virtual-shipping-rate", {
    name: "Physical parcel",
    zone: "virtual-shipping-zone",
    type: "flat",
    flatRateAmountMinor: cost.amount ?? 0,
    ...(cost.expression ? { flatRateCostExpression: cost.expression } : null),
    flatRateNoClassAmountMinor: 0,
    flatRateClassCalculation: "class",
    flatRateClassCosts: [],
    flatRateCurrency: "USD",
    enabled: true,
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
}

it("does not show or charge shipping for a virtual-only cart, including a retained old selection", async () => {
  await createShippingRate({ amount: 700 });
  expect((await setItem(owner, "sand", 1)).status).toBe(200);
  const physicalQuote = await getCheckoutQuote("tancommerce", "shopper:first", {
    request: new Request(origin),
  });
  expect(physicalQuote.shippingMethods).toEqual([
    { id: "virtual-shipping-rate", name: "Physical parcel", amount: 700, currency: "USD" },
  ]);
  const selected = await op("tancommerceSetCheckoutShippingMethod", {
    token: owner,
    method: "POST",
    input: { shippingMethodId: "virtual-shipping-rate" },
  });
  expect(selected.status).toBe(200);

  await commitDocument("product", "virtual-service", {
    title: "Remote consultation",
    virtual: true,
    published: true,
  });
  await commitDocument("product_variant", "virtual-service-variant", {
    ...variant,
    product: "virtual-service",
    sku: "REMOTE-CONSULTATION",
    virtual: false,
    weight: "50",
  });
  expect(
    (
      await getAs(systemContext("inspect virtual variant"), {
        collection: "product_variant",
        id: "virtual-service-variant",
        populate: false,
      })
    )?.doc.virtual,
  ).toBe(false);
  await expect(loadCatalogSelection("virtual-service-variant", 1)).resolves.toMatchObject({
    requiresShipping: false,
  });
  expect((await setItem(owner, "virtual-service-variant", 1)).status).toBe(200);
  expect((await setItem(owner, "sand", 0)).status).toBe(200);

  const cart = await (await op("tancommerceGetCart", { token: owner })).json();
  expect(cart).toMatchObject({ result: { shippingMethodId: "virtual-shipping-rate" } });
  const quote = await getCheckoutQuote("tancommerce", "shopper:first", {
    request: new Request(origin),
  });

  expect(quote).toMatchObject({
    shippingRequired: false,
    adjustments: { shipping: 0 },
    payableAmount: 2300,
    shippingMethods: [],
  });
  expect(quote.shippingMethodRequired).toBeUndefined();
  expect(quote.adjustments.shippingMethodId).toBeUndefined();

  const rejectedResolvers = [
    vi.fn(async () => ({ shipping: 1, discount: 0, tax: 0 })),
    vi.fn(async () => ({
      shipping: 0,
      discount: 0,
      tax: 0,
      shippingMethodId: "virtual-shipping-rate",
    })),
  ];
  for (const resolveAdjustments of rejectedResolvers) {
    await expect(
      getCheckoutQuote("tancommerce", "shopper:first", {
        request: new Request(origin),
        resolveAdjustments,
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(resolveAdjustments).toHaveBeenCalledWith(
      expect.not.objectContaining({ shippingMethodId: "virtual-shipping-rate" }),
    );
  }
}, 30_000);

it("prices mixed-cart flat rates from shippable lines only", async () => {
  await commitDocument("product", "parcel", {
    title: "Physical parcel",
    productType: "variable",
    weight: "2",
    published: true,
  });
  await commitDocument("product_variant", "parcel-variant", {
    ...variant,
    product: "parcel",
    sku: "PHYSICAL-PARCEL",
    virtual: false,
  });
  await commitDocument("product", "virtual-service", {
    title: "Remote consultation",
    productType: "variable",
    published: true,
  });
  await commitDocument("product_variant", "virtual-service-variant", {
    ...variant,
    product: "virtual-service",
    sku: "REMOTE-CONSULTATION",
    priceCents: 5000,
    virtual: true,
    weight: "50",
  });
  expect(
    (
      await getAs(systemContext("inspect mixed-cart virtual variant"), {
        collection: "product_variant",
        id: "virtual-service-variant",
        populate: false,
      })
    )?.doc.virtual,
  ).toBe(true);
  await expect(loadCatalogSelection("virtual-service-variant", 1)).resolves.toMatchObject({
    requiresShipping: false,
  });
  await createShippingRate({ expression: "0.1 * [qty] + [weight] + [cost] * 0.01" });
  expect((await setItem(owner, "parcel-variant", 1)).status).toBe(200);
  expect((await setItem(owner, "virtual-service-variant", 1)).status).toBe(200);

  const resolveAdjustments = vi.fn(async () => ({ shipping: 0, discount: 0, tax: 0 }));
  const quote = await getCheckoutQuote("tancommerce", "shopper:first", {
    request: new Request(origin),
    resolveAdjustments,
  });

  expect(quote.shippingRequired).toBe(true);
  expect(resolveAdjustments).toHaveBeenCalledWith(
    expect.objectContaining({
      items: expect.arrayContaining([
        expect.objectContaining({ variantId: "parcel-variant", requiresShipping: true }),
        expect.objectContaining({
          variantId: "virtual-service-variant",
          requiresShipping: false,
        }),
      ]),
    }),
  );
  expect(quote.shippingMethods).toEqual([
    { id: "virtual-shipping-rate", name: "Physical parcel", amount: 233, currency: "USD" },
  ]);
  expect(
    (
      await op("tancommerceSetCheckoutShippingMethod", {
        token: owner,
        method: "POST",
        input: { shippingMethodId: "virtual-shipping-rate" },
      })
    ).status,
  ).toBe(200);
  const selectedQuote = await getCheckoutQuote("tancommerce", "shopper:first", {
    request: new Request(origin),
  });
  expect(selectedQuote.adjustments).toMatchObject({
    shipping: 233,
    shippingMethodId: "virtual-shipping-rate",
  });
  expect(selectedQuote.payableAmount).toBe(7533);
}, 30_000);
