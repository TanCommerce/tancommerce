import { commitDocument } from "@tanstack/cms-core/server";
import { expect, it } from "vite-plus/test";
import { z } from "zod";
import { op, staff, viewer } from "./checkout-fixture.ts";

const resultSchema = z.object({
  result: z.object({
    csv: z.string(),
    count: z.number(),
    unsupported: z.array(z.object({ productId: z.string(), reason: z.string() })),
    limitations: z.array(z.string()),
  }),
});

async function seed() {
  await commitDocument("product_attribute", "csv-color", { name: "Color", published: true });
  await commitDocument("product_attribute_term", "csv-red", {
    name: "Red",
    attribute: "csv-color",
    published: true,
  });
  await commitDocument("product_attribute_term", "csv-blue", {
    name: "Blue",
    attribute: "csv-color",
    published: true,
  });
  await commitDocument("product", "csv-shirt", {
    title: "Shirt",
    sku: "SHIRT",
    mpn: "000123",
    purchaseNote: "Instructions",
    shortDescription: "Brief",
    featured: true,
    productType: "variable",
    published: true,
    attributeTerms: ["csv-red", "csv-blue"],
    defaultVariationTerms: ["csv-red"],
  });
  for (const [id, sku, terms, any] of [
    ["csv-red-v", "SHIRT-RED", ["csv-red"], []],
    ["csv-any-v", "SHIRT-ANY", [], ["csv-color"]],
  ] as const) {
    await commitDocument("product_variant", id, {
      product: "csv-shirt",
      sku,
      mpn: "0000123",
      purchaseNote: "Red instructions",
      ...(sku === "SHIRT-RED" ? { gtin: "00012345678905" } : null),
      currency: "USD",
      priceCents: 1200,
      inventory: 3,
      trackInventory: true,
      lowStockAmountOverrideEnabled: true,
      lowStockAmount: 0,
      isActive: true,
      published: true,
      variationAttributeTerms: [...terms],
      variationAnyAttributes: [...any],
    });
  }
}

it("exports a variable product with defaults, fixed and wildcard variations", async () => {
  await seed();
  const response = await op("tancommerceExportVariableProductsCsv", {
    token: staff,
    input: { productIds: ["csv-shirt"] },
  });
  expect(response.status, await response.clone().text()).toBe(200);
  const result = resultSchema.parse(await response.json()).result;
  expect(result.unsupported).toEqual([]);
  expect(result.count).toBe(1);
  const [header, ...rows] = result.csv
    .trimEnd()
    .split("\n")
    .map((line) =>
      [...("," + line).matchAll(/,(?:"((?:[^"]|"")*)"|([^,]*))/g)].map((match) =>
        (match[1] ?? match[2]).replaceAll('""', '"'),
      ),
    );
  const cells = rows.map((values) =>
    Object.fromEntries(header.map((name, index) => [name, values[index]])),
  );
  expect(cells[0]).toMatchObject({
    Type: "variable",
    SKU: "SHIRT",
    MPN: "000123",
    "Purchase note": "Instructions",
    "Short description": "Brief",
    "Is featured?": "1",
    "Attribute 1 name": "Color",
    "Attribute 1 value(s)": "Red, Blue",
    "Attribute 1 default": "Red",
  });
  expect(cells).toContainEqual(
    expect.objectContaining({
      Type: "variation",
      SKU: "SHIRT-RED",
      MPN: "0000123",
      "Purchase note": "Red instructions",
      "GTIN, UPC, EAN, or ISBN": "00012345678905",
      Parent: "SHIRT",
      "Visibility in catalog": "visible",
      "Tax status": "taxable",
      "Attribute 1 value(s)": "Red",
      "Regular price": "12.00",
      "Low stock amount": "0",
    }),
  );
  expect(cells).toContainEqual(
    expect.objectContaining({
      SKU: "SHIRT-ANY",
      Parent: "SHIRT",
      "Attribute 1 name": "Color",
      "Attribute 1 value(s)": "",
    }),
  );
});

it("requires staff and reports unsupported products without partial rows", async () => {
  await seed();
  await commitDocument("product", "csv-unsupported", {
    title: "Has image",
    sku: "IMAGE",
    productType: "variable",
    image: "private-asset",
    published: true,
    attributeTerms: ["csv-red"],
  });
  const forbidden = await op("tancommerceExportVariableProductsCsv", {
    token: viewer,
    input: { productIds: ["csv-shirt"] },
  });
  expect(forbidden.status).toBe(403);
  const response = await op("tancommerceExportVariableProductsCsv", {
    token: staff,
    input: { productIds: ["csv-unsupported", "missing"] },
  });
  expect(response.status).toBe(200);
  const result = resultSchema.parse(await response.json()).result;
  expect(result.count).toBe(0);
  expect(result.unsupported.map(({ productId }) => productId)).toEqual([
    "csv-unsupported",
    "missing",
  ]);
  expect(result.csv).not.toContain("private-asset");
});

it("preserves scheduled sale and shared stock and rejects duplicate SKU identities", async () => {
  await commitDocument("product_attribute", "size", { name: "Size", published: true });
  await commitDocument("product_attribute_term", "large", {
    name: "Large",
    attribute: "size",
    published: true,
  });
  await commitDocument("product", "shared", {
    title: "Shared",
    sku: "SHARED",
    productType: "variable",
    published: true,
    attributeTerms: ["large"],
    sharedStockEnabled: true,
    sharedStockQuantity: 7,
    lowStockAmountOverride: { enabled: true, amount: 4 },
    backorders: "notify",
  });
  await commitDocument("product_variant", "shared-v", {
    product: "shared",
    sku: "SHARED-L",
    currency: "USD",
    priceCents: 2000,
    salePriceEnabled: true,
    salePriceCents: "1500",
    saleStartsOn: "2026-12-01",
    saleEndsOn: "2026-12-31",
    stockSource: "product",
    trackInventory: false,
    inventory: 0,
    isActive: true,
    published: true,
    variationAttributeTerms: ["large"],
  });
  const response = await op("tancommerceExportVariableProductsCsv", {
    token: staff,
    input: { productIds: ["shared"] },
  });
  const result = resultSchema.parse(await response.json()).result;
  expect(result.unsupported).toEqual([]);
  expect(result.csv).toContain("2026-12-01");
  expect(result.csv).toContain("2026-12-31");
  expect(result.csv).toContain("15.00");
  expect(result.csv).toContain(",7,4,notify,");
  expect(result.csv).toContain(",,notify,");
  await commitDocument("product_variant", "collision", {
    product: "shared",
    sku: "shared-l",
    currency: "USD",
    priceCents: 100,
    inventory: 1,
    isActive: true,
    published: true,
  });
  const collision = await op("tancommerceExportVariableProductsCsv", {
    token: staff,
    input: { productIds: ["shared"] },
  });
  const blocked = resultSchema.parse(await collision.json()).result;
  expect(blocked.count).toBe(0);
  expect(blocked.unsupported).toEqual([
    expect.objectContaining({
      productId: "shared",
      reason: expect.stringContaining("unique"),
    }),
  ]);
});

it("blocks spreadsheet formulas without returning unsafe CSV", async () => {
  await seed();
  await commitDocument("product", "csv-shirt", {
    title: "Shirt",
    sku: "SHIRT",
    productType: "variable",
    published: true,
    description: '=HYPERLINK("https://example.test")',
    attributeTerms: ["csv-red", "csv-blue"],
    defaultVariationTerms: ["csv-red"],
  });
  const response = await op("tancommerceExportVariableProductsCsv", {
    token: staff,
    input: { productIds: ["csv-shirt"] },
  });
  expect(response.status).toBe(409);
  expect(await response.text()).not.toContain("HYPERLINK");
});

it("exports raw customs fields for variable parents and variations", async () => {
  await seed();
  const storage = await import("@tanstack/cms-core/server");
  const store = await storage.getStorage();
  for (const [collection, id, fields] of [
    [
      "product",
      "csv-shirt",
      {
        customsCommodityCode: "001234",
        customsCountryOfOrigin: "NG",
        customsDescription: "Cotton shirt",
      },
    ],
    [
      "product_variant",
      "csv-red-v",
      {
        customsCommodityCode: "00123456",
        customsCountryOfOrigin: "GB",
        customsDescription: "Red shirt",
      },
    ],
  ] as const) {
    const doc = await store.getDocument(collection, id);
    if (!doc) {
      throw new Error("Missing fixture");
    }
    await commitDocument(collection, id, { ...doc.doc, ...fields });
  }
  const response = await op("tancommerceExportVariableProductsCsv", {
    token: staff,
    input: { productIds: ["csv-shirt"] },
  });
  expect(response.status).toBe(200);
  const result = resultSchema.parse(await response.json()).result;
  expect(result.unsupported).toEqual([]);
  expect(result.csv).toContain("00123456");
  expect(result.csv).toContain("Red shirt");
});
