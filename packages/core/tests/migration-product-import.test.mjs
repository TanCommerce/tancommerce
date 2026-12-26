import { getStorage } from "@tanstack/cms-core/server";
import { expect, it } from "vite-plus/test";
import { planWooProductCsv } from "../../../scripts/woocommerce-parity/migration-product-csv.mjs";
import { op, staff, viewer } from "./checkout-fixture.ts";

it("imports a converted Woo product through the authorized CMS operation", async () => {
  const snapshot = {
    woocommerceVersion: "11.4.1",
    currencyDecimals: { USD: 2 },
    products: [
      {
        id: 734,
        type: "simple",
        sku: "MIGRATION-MUG",
        name: "Migration mug",
        slug: "original-coffee-cup",
        status: "publish",
        regular_price: "12.34",
        sale_price: "9.50",
        mpn: "00042",
        virtual: false,
        catalog_visibility: "visible",
        description: "Blue glaze",
        tax_status: "taxable",
        tax_class: "",
        manage_stock: true,
        stock_quantity: 3,
        stock_status: "instock",
        backorders: "notify",
        low_stock_amount: 2,
        sold_individually: false,
        reviews_allowed: true,
        menu_order: 4,
      },
    ],
  };
  const { csv, diagnostics } = planWooProductCsv(snapshot, {
    currency: "USD",
    priceBasis: "exclusive",
  });
  expect(diagnostics).toEqual([]);
  expect(csv).toBeTruthy();
  const input = { csv };
  const denied = await op("tancommerceImportProductsCsv", { token: viewer, method: "POST", input });
  expect(denied.status).not.toBe(200);
  const preview = await op("tancommercePreviewProductsCsvImport", {
    token: staff,
    method: "POST",
    input,
  });
  expect(preview.status, await preview.clone().text()).toBe(200);
  expect(await preview.json()).toMatchObject({
    result: { status: "ready", count: 1, existing: 0, errors: [] },
  });
  const imported = await op("tancommerceImportProductsCsv", {
    token: staff,
    method: "POST",
    input,
  });
  expect(imported.status, await imported.clone().text()).toBe(200);
  expect(await imported.json()).toMatchObject({
    result: { status: "imported", imported: 1, errors: [] },
  });
  const storage = await getStorage();
  const products = await storage.queryDocuments({ collections: ["product"], publishedOnly: false });
  const variants = await storage.queryDocuments({
    collections: ["product_variant"],
    publishedOnly: false,
  });
  const product = products.items.find((item) => item.doc.title === "Migration mug");
  const variant = variants.items.find((item) => item.doc.sku === "MIGRATION-MUG");
  expect(product?.doc).toMatchObject({
    slug: "original-coffee-cup",
    mpn: "00042",
    description: "Blue glaze",
    backorders: "notify",
    published: true,
    taxStatus: "taxable",
    menuOrder: 4,
  });
  expect(variant?.doc).toMatchObject({
    product: product?.id,
    currency: "USD",
    priceCents: 1234,
    salePriceEnabled: true,
    salePriceCents: "950",
    inventory: 3,
    trackInventory: true,
    stockStatus: "in_stock",
  });
  const replay = await op("tancommerceImportProductsCsv", { token: staff, method: "POST", input });
  expect(await replay.json()).toMatchObject({ result: { imported: 0, updated: 0, skipped: 1 } });
  const collision = await op("tancommercePreviewProductsCsvImport", {
    token: staff,
    method: "POST",
    input: {
      csv: "Type,SKU,Name,Published,Regular price,TanCommerce currency,TanCommerce slug\nsimple,OTHER,Other,1,1.00,USD,original-coffee-cup",
    },
  });
  expect(await collision.json()).toMatchObject({
    result: { status: "invalid", errors: [{ field: "TanCommerce slug" }] },
  });
});
