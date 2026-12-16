import { commitDocument, getAs, publicContext } from "@tanstack/cms-core/server";
import { expect, it, vi } from "vite-plus/test";
import { browseCatalog } from "../src/catalog.ts";
import { getCheckoutQuote } from "../src/checkout-quote.ts";
import { STORE_WEIGHT_UNIT_SETTING_ID } from "../src/shipping-weight.ts";
import { owner, origin, op, setItem, variant, writeVariant } from "./checkout-fixture.ts";

it("prices package and class weight from private catalog data and passes trusted unit context", async () => {
  await commitDocument("shipping_class", "heavy", {
    name: "Heavy",
    slug: "heavy",
    published: false,
  });
  await commitDocument("shipping_class", "small", {
    name: "Small",
    slug: "small",
    published: false,
  });
  await commitDocument("product", "mug", {
    title: "Mug",
    weight: "1.5",
    shippingClass: "heavy",
    published: true,
  });
  await writeVariant("sand");
  await commitDocument("product_variant", "slate", {
    ...variant,
    sku: "SLATE",
    weight: "2",
    shippingClass: "small",
  });
  await commitDocument("product", "unweighted", {
    title: "Unweighted product",
    published: true,
  });
  await commitDocument("product_variant", "unweighted-variant", {
    ...variant,
    product: "unweighted",
    sku: "UNWEIGHTED",
  });
  await commitDocument("product", "digital", {
    title: "Digital product",
    productType: "digital",
    weight: "100",
    published: true,
  });
  await commitDocument("product_variant", "digital-variant", {
    ...variant,
    product: "digital",
    sku: "DIGITAL",
  });
  await commitDocument("store_settings", STORE_WEIGHT_UNIT_SETTING_ID, {
    key: "weight_unit",
    valueJson: "kg",
    published: false,
  });
  await commitDocument("shipping_zone", "weight-zone", {
    name: "United States",
    order: 0,
    locations: [{ type: "country", countryCode: "US" }],
    postcodes: [],
    published: false,
  });
  await commitDocument("shipping_method", "weight-rate", {
    name: "Weight rate",
    zone: "weight-zone",
    type: "flat",
    flatRateAmountMinor: 0,
    flatRateCostExpression: "2 * [weight]",
    flatRateNoClassCostExpression: "[weight]",
    flatRateClassCalculation: "class",
    flatRateClassCosts: [
      { shippingClassId: "heavy", amountMinor: 0, expression: "[weight]" },
      { shippingClassId: "small", amountMinor: 0, expression: "[weight]" },
    ],
    flatRateCurrency: "USD",
    enabled: true,
    published: false,
  });

  const spoofed = await op("tancommerceSetCartItem", {
    token: owner,
    method: "POST",
    input: { variantId: "sand", quantity: 2, weight: 500 },
  });
  expect(spoofed.status).toBe(400);
  expect((await setItem(owner, "sand", 2)).status).toBe(200);
  expect((await setItem(owner, "slate", 1)).status).toBe(200);
  expect((await setItem(owner, "unweighted-variant", 1)).status).toBe(200);
  expect((await setItem(owner, "digital-variant", 1)).status).toBe(200);
  expect(
    JSON.stringify(await (await op("tancommerceGetCart", { token: owner })).json()),
  ).not.toContain('"weight":');

  for (const [collection, id] of [
    ["product", "mug"],
    ["product_variant", "sand"],
  ] as const) {
    let publicRecord: Awaited<ReturnType<typeof getAs>> | undefined;
    try {
      publicRecord = await getAs(publicContext(), { collection, id, populate: false });
    } catch {
      // An explicit denial is an acceptable private outcome.
    }
    expect(publicRecord?.doc.weight).toBeUndefined();
  }

  const destination = await op("tancommerceSetCheckoutDestination", {
    token: owner,
    method: "POST",
    input: { destination: { country: "US" } },
  });
  expect(destination.status).toBe(200);
  const selectedMethod = await op("tancommerceSetCheckoutShippingMethod", {
    token: owner,
    method: "POST",
    input: { shippingMethodId: "weight-rate" },
  });
  expect(selectedMethod.status).toBe(200);

  const resolveAdjustments = vi.fn(async () => ({
    shipping: 1500,
    discount: 0,
    tax: 0,
    shippingMethodId: "weight-rate",
  }));
  const quote = await getCheckoutQuote("tancommerce", "shopper:first", {
    request: new Request(origin),
    resolveAdjustments,
  });
  expect(quote.adjustments.shipping).toBe(1500);
  expect(JSON.stringify(quote)).not.toContain('"weight":');
  expect(resolveAdjustments).toHaveBeenCalledWith(
    expect.objectContaining({
      items: expect.arrayContaining([
        expect.objectContaining({ variantId: "sand", weight: 1.5, weightUnit: "kg" }),
        expect.objectContaining({ variantId: "slate", weight: 2, weightUnit: "kg" }),
        expect.objectContaining({
          variantId: "unweighted-variant",
          weight: 0,
          weightUnit: "kg",
        }),
        expect.not.objectContaining({ variantId: "digital-variant", weight: expect.anything() }),
      ]),
    }),
  );
  expect(
    JSON.stringify(await browseCatalog({ page: 1, pageSize: 10, order: "title-asc" })),
  ).not.toContain('"weight":');

  const previousVersion = quote.version;
  await commitDocument("store_settings", STORE_WEIGHT_UNIT_SETTING_ID, {
    key: "weight_unit",
    valueJson: "lbs",
    published: false,
  });
  const reinterpretedQuote = await getCheckoutQuote("tancommerce", "shopper:first", {
    request: new Request(origin),
    resolveAdjustments,
  });
  expect(reinterpretedQuote.version).not.toBe(previousVersion);

  resolveAdjustments.mockResolvedValue({
    shipping: 1800,
    discount: 0,
    tax: 0,
    shippingMethodId: "weight-rate",
  });
  await commitDocument("product", "mug", {
    title: "Mug",
    weight: "2",
    shippingClass: "heavy",
    published: true,
  });
  const changedWeightQuote = await getCheckoutQuote("tancommerce", "shopper:first", {
    request: new Request(origin),
    resolveAdjustments,
  });
  expect(changedWeightQuote.adjustments.shipping).toBe(1800);
  expect(changedWeightQuote.version).not.toBe(reinterpretedQuote.version);
  expect(resolveAdjustments).toHaveBeenLastCalledWith(
    expect.objectContaining({
      items: expect.arrayContaining([
        expect.objectContaining({ variantId: "sand", weight: 2, weightUnit: "lbs" }),
      ]),
    }),
  );
});
