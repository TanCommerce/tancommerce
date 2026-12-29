import { commitDocument } from "@tanstack/cms-core/server";
import { expect, it } from "vite-plus/test";
import { z } from "zod";
import { browseCatalog, readCatalogProduct } from "../src/catalog.ts";
import { parseProductCsvImport } from "../src/product-csv-import.ts";
import { op, staff } from "./checkout-fixture.ts";

async function importProducts(csv: string, updateExisting = false) {
  const response = await op("tancommerceImportProductsCsv", {
    token: staff,
    method: "POST",
    input: { csv, updateExisting },
  });
  expect(response.status, await response.clone().text()).toBe(200);
  return z
    .object({ result: z.object({ status: z.string(), errors: z.array(z.unknown()) }) })
    .parse(await response.json()).result;
}

it("imports and exports featured flags and short descriptions without overwriting omitted fields", async () => {
  const base = "Type,SKU,Name,Published,Regular price,TanCommerce currency";
  const csv =
    base +
    ",Is featured?,Short description,Description\n" +
    String.raw`simple,FEATURED-1,Featured,1,10,USD,1,"Brief\nSecond",Long`;
  expect(await importProducts(csv)).toMatchObject({ status: "imported", errors: [] });
  const exported = await op("tancommerceExportProductsCsv", {
    token: staff,
    input: { skus: ["FEATURED-1"] },
  });
  const out = z.object({ result: z.object({ csv: z.string() }) }).parse(await exported.json())
    .result.csv;
  expect(parseProductCsvImport(out).rows[0]).toMatchObject({
    featured: true,
    shortDescription: "Brief\nSecond",
    description: "Long",
  });
  expect(await importProducts(base + "\nsimple,FEATURED-1,Featured,1,10,USD", true)).toMatchObject({
    status: "imported",
  });
  const preserved = await op("tancommerceExportProductsCsv", {
    token: staff,
    input: { skus: ["FEATURED-1"] },
  });
  expect(
    parseProductCsvImport(
      z.object({ result: z.object({ csv: z.string() }) }).parse(await preserved.json()).result.csv,
    ).rows[0],
  ).toMatchObject({ featured: true, shortDescription: "Brief\nSecond" });
  expect(
    await importProducts(
      base + ",Is featured?,Short description\nsimple,FEATURED-1,Featured,1,10,USD,0,",
      true,
    ),
  ).toMatchObject({ status: "imported" });
  expect(
    await importProducts(base + ",Is featured?\nsimple,FEATURED-1,Featured,1,10,USD,maybe", true),
  ).toMatchObject({
    status: "invalid",
    errors: [expect.objectContaining({ field: "Is featured?" })],
  });
}, 30_000);

it("filters only published featured products before pagination", async () => {
  for (const [id, featured, published] of [
    ["featured-public", true, true],
    ["featured-draft", true, false],
    ["ordinary-public", false, true],
  ] as const) {
    await commitDocument("product", id, {
      title: id,
      featured,
      shortDescription: "Brief",
      published,
    });
    await commitDocument("product_variant", id + "-v", {
      product: id,
      sku: id,
      currency: "USD",
      priceCents: 100,
      inventory: 1,
      published: true,
    });
  }
  const page = await browseCatalog({ page: 1, pageSize: 1, filters: { featured: true } });
  expect(page.items.map(({ id }) => id)).toEqual(["featured-public"]);
  expect(page.items[0]).toMatchObject({ featured: true, shortDescription: "Brief" });
  expect(await readCatalogProduct("featured-draft")).toBeNull();
  expect(
    (await browseCatalog({ page: 1, filters: { featured: false } })).items.map(({ id }) => id),
  ).toContain("ordinary-public");
}, 30_000);
