import { commitDocument } from "@tanstack/cms-core/server";
import { expect, it } from "vite-plus/test";
import { z } from "zod";
import { op, staff, viewer } from "./checkout-fixture.ts";

const exportResultSchema = z.object({
  result: z.object({
    csv: z.string(),
    count: z.number().int().nonnegative(),
    unsupported: z.array(
      z.object({ productId: z.string(), productType: z.string(), reason: z.string() }),
    ),
    omissions: z.array(z.object({ productId: z.string(), field: z.string(), reason: z.string() })),
    limitations: z.array(z.string()),
  }),
});

it("exports representable simple products and reports skipped or omitted product data", async () => {
  await commitDocument("product_category", "drinkware", {
    name: "Drinkware",
    slug: "drinkware",
    published: true,
  });
  await commitDocument("product_category", "travel-mugs", {
    name: "Travel mugs",
    slug: "travel-mugs",
    parent: "drinkware",
    published: true,
  });
  await commitDocument("product_tag", "gift", { name: "Gift", slug: "gift", published: true });
  await commitDocument("shipping_class", "parcel", {
    name: "Light parcel",
    slug: "light-parcel",
    published: true,
  });
  await commitDocument("product", "csv-mug", {
    title: "CSV mug",
    description: "Blue glaze",
    productType: "simple",
    categories: ["travel-mugs"],
    tags: ["gift"],
    image: "host-private-media-id",
    shippingClass: "parcel",
    soldIndividually: true,
    published: true,
  });
  await commitDocument("product_variant", "csv-mug-variant", {
    product: "csv-mug",
    sku: "MUG-CSV-1",
    currency: "USD",
    priceCents: 2300,
    salePriceEnabled: true,
    salePriceCents: "1999",
    saleStartsOn: "2026-12-01",
    saleEndsOn: "2026-12-31",
    inventory: 4,
    isActive: true,
    trackInventory: true,
    backorders: "notify",
    weight: "0.42",
    published: true,
  });
  await commitDocument("product", "csv-variable", {
    title: "CSV variable product",
    productType: "variable",
    published: true,
  });
  await commitDocument("product_variant", "csv-variable-variant", {
    product: "csv-variable",
    sku: "VARIABLE-1",
    currency: "USD",
    priceCents: 1000,
    inventory: 1,
    isActive: true,
    published: true,
  });
  await commitDocument("product", "csv-product-with-draft-variant", {
    title: "Published product with draft variant",
    productType: "simple",
    published: true,
  });
  await commitDocument("product_variant", "csv-draft-variant", {
    product: "csv-product-with-draft-variant",
    sku: "DRAFT-VARIANT",
    currency: "USD",
    priceCents: 1000,
    inventory: 1,
    isActive: true,
    published: false,
  });

  const response = await op("tancommerceExportProductsCsv", { token: staff });
  expect(response.status, await response.clone().text()).toBe(200);
  const result = exportResultSchema.parse(await response.json()).result;
  expect(result.csv).toContain("TanCommerce currency");
  expect(result.csv).toContain("Weight (lbs)");
  expect(result.csv).toContain("MUG-CSV-1");
  expect(result.csv).toContain("Drinkware > Travel mugs");
  expect(result.csv).toContain("23.00");
  expect(result.csv).toContain("19.99");
  expect(result.csv).not.toContain("host-private-media-id");
  expect(result.count).toBeGreaterThanOrEqual(1);
  expect(result.unsupported).toContainEqual(
    expect.objectContaining({
      productId: "csv-variable",
      productType: "variable",
      reason: expect.stringContaining("only supports simple products"),
    }),
  );
  expect(result.unsupported).toContainEqual(
    expect.objectContaining({
      productId: "csv-product-with-draft-variant",
      reason: expect.stringContaining("unpublished variant"),
    }),
  );
  expect(result.omissions).toContainEqual(
    expect.objectContaining({ productId: "csv-mug", field: "Images" }),
  );
  expect(result.limitations).toContainEqual(expect.stringContaining("does not import"));
});

it("requires staff content-read access for product CSV export", async () => {
  for (const token of [undefined, viewer]) {
    const response = await op("tancommerceExportProductsCsv", { token });
    expect(response.status, await response.clone().text()).not.toBe(200);
  }
});
