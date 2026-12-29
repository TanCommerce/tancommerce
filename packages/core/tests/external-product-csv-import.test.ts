import { getStorage } from "@tanstack/cms-core/server";
import { expect, it } from "vite-plus/test";
import { parseProductCsvImport } from "../src/product-csv-import.ts";
import { op, staff, viewer } from "./checkout-fixture.ts";

const header =
  "Type,SKU,Name,Published,Regular price,Sale price,TanCommerce currency,External URL,Button text";
const priced =
  header + "\nexternal,EXT-1,Merchant item,1,25.00,19.99,USD,https://merchant.example/item,Visit";
const unpriced = header + "\nexternal,EXT-2,Unpriced item,1,,,,https://merchant.example/other,Shop";

it("imports and updates external products by stable SKU without creating checkout variants", async () => {
  const response = await op("tancommerceImportProductsCsv", {
    token: staff,
    method: "POST",
    input: {
      csv: priced + "\nexternal,EXT-2,Unpriced item,1,,,,https://merchant.example/other,Shop",
    },
  });
  expect(response.status, await response.clone().text()).toBe(200);
  expect(await response.json()).toMatchObject({ result: { status: "imported", imported: 2 } });
  const storage = await getStorage();
  const products = await storage.queryDocuments({ collections: ["product"], publishedOnly: false });
  const product = products.items.find((item) => item.doc.sku === "EXT-1");
  const noPrice = products.items.find((item) => item.doc.sku === "EXT-2");
  expect(product?.doc).toMatchObject({
    productType: "external",
    externalUrl: "https://merchant.example/item",
    externalPriceEnabled: true,
    externalPriceCents: 2500,
    externalCurrency: "USD",
    externalSalePriceEnabled: true,
    externalSalePriceCents: "1999",
  });
  expect(noPrice?.doc).toMatchObject({ externalPriceEnabled: false });
  const variants = await storage.queryDocuments({
    collections: ["product_variant"],
    publishedOnly: false,
  });
  expect(variants.items.some((item) => item.doc.product === product?.id)).toBe(false);
  const update = await op("tancommerceImportProductsCsv", {
    token: staff,
    method: "POST",
    input: { csv: priced.replace("/item", "/updated"), updateExisting: true },
  });
  expect(await update.json()).toMatchObject({ result: { status: "imported", updated: 1 } });
  const updated = await storage.getDocument("product", product!.id);
  expect(updated?.doc.externalUrl).toBe("https://merchant.example/updated");
  const exported = await op("tancommerceExportProductsCsv", {
    token: staff,
    input: { skus: ["EXT-1", "EXT-2"] },
  });
  expect(exported.status).toBe(200);
  const result = await exported.json();
  expect(result).toMatchObject({ result: { count: 2, unsupported: [] } });
  expect(JSON.stringify(result)).toContain("https://merchant.example/updated");
  expect(JSON.stringify(result)).toContain("https://merchant.example/other");

  expect(
    (
      await op("tancommerceImportProductsCsv", {
        token: viewer,
        method: "POST",
        input: { csv: unpriced },
      })
    ).status,
  ).not.toBe(200);
});

it("rejects unsafe destinations and stock before any writes", async () => {
  for (const url of ["javascript:alert(1)", "https://user:secret@merchant.example/item", ""]) {
    expect(
      parseProductCsvImport(priced.replace("https://merchant.example/item", url)).errors.map(
        (e) => e.field,
      ),
    ).toContain("External URL");
  }
  const bad = await op("tancommerceImportProductsCsv", {
    token: staff,
    method: "POST",
    input: { csv: priced + "\nexternal,EXT-BAD,Bad,1,10,,USD,javascript:bad,Shop" },
  });
  expect(await bad.json()).toMatchObject({ result: { status: "invalid", imported: 0 } });
  const stock =
    "Type,SKU,Name,Published,Regular price,TanCommerce currency,External URL,Stock\nexternal,EXT-3,Item,1,10,USD,https://merchant.example,2";
  expect(parseProductCsvImport(stock).errors.map((e) => e.field)).toContain("Stock");
});
