import { commitDocument, getStorage } from "@tanstack/cms-core/server";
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

it("imports and reconciles reviewed category paths through CMS staff operations", async () => {
  const snapshot = {
    woocommerceVersion: "11.4.1",
    currencyDecimals: { USD: 2 },
    categoryMappings: [
      { sourceId: 17, sourceName: "Mugs", sourceSlug: "mugs", path: ["Home", "Cups, mugs"] },
    ],
    tagMappings: [
      { sourceId: 21, sourceName: "Gift", sourceSlug: "gift", targetName: "Gift, wrap" },
    ],
    products: [
      {
        id: 735,
        type: "simple",
        sku: "CATEGORY-MUG",
        name: "Category mug",
        slug: "category-mug",
        status: "publish",
        regular_price: "12.00",
        sale_price: "",
        virtual: false,
        catalog_visibility: "visible",
        description: "Mug",
        tax_status: "taxable",
        tax_class: "",
        manage_stock: true,
        stock_quantity: 3,
        stock_status: "instock",
        backorders: "no",
        low_stock_amount: null,
        sold_individually: false,
        reviews_allowed: true,
        menu_order: 0,
        categories: [{ id: 17, name: "Mugs", slug: "mugs" }],
        tags: [{ id: 21, name: "Gift", slug: "gift" }],
      },
    ],
  };
  const { csv, diagnostics } = planWooProductCsv(snapshot, {
    currency: "USD",
    priceBasis: "exclusive",
  });
  expect(diagnostics).toEqual([]);
  const input = { csv };
  const denied = await op("tancommerceImportProductsCsv", { token: viewer, method: "POST", input });
  expect(denied.status).not.toBe(200);
  const preview = await op("tancommercePreviewProductsCsvImport", {
    token: staff,
    method: "POST",
    input,
  });
  expect(await preview.json()).toMatchObject({ result: { status: "ready", count: 1 } });
  const imported = await op("tancommerceImportProductsCsv", {
    token: staff,
    method: "POST",
    input,
  });
  expect(await imported.json()).toMatchObject({ result: { status: "imported", imported: 1 } });
  const exported = await op("tancommerceExportProductsCsv", {
    token: staff,
    input: { skus: ["CATEGORY-MUG"] },
  });
  expect(exported.status, await exported.clone().text()).toBe(200);
  const { reconcileProductCsv } =
    await import("../../../scripts/woocommerce-parity/reconcile-product-csv.mjs");
  const result = await exported.json();
  expect(reconcileProductCsv(csv, result).reconciled).toBe(true);
  result.result.csv = result.result.csv.replace("Cups", "Bowls");
  expect(reconcileProductCsv(csv, result).reconciled).toBe(false);
});

it("blocks ambiguous and unpublished target category paths before any write", async () => {
  await commitDocument("product_category", "home-a", {
    name: "Home",
    slug: "home-a",
    published: true,
  });
  await commitDocument("product_category", "home-b", {
    name: "Home",
    slug: "home-b",
    published: true,
  });
  await commitDocument("product_category", "draft", {
    name: "Draft",
    slug: "draft",
    published: false,
  });
  for (const category of ["Home", "Draft"]) {
    const csv =
      "Type,SKU,Name,Published,Regular price,TanCommerce currency,Categories\nsimple,SAFE,Safe,1,10.00,USD," +
      category;
    for (const name of ["tancommercePreviewProductsCsvImport", "tancommerceImportProductsCsv"]) {
      const response = await op(name, { token: staff, method: "POST", input: { csv } });
      expect(await response.json()).toMatchObject({
        result: { status: "invalid", errors: [{ field: "Categories" }] },
      });
    }
  }
  const storage = await getStorage();
  const products = await storage.queryDocuments({ collections: ["product"], publishedOnly: false });
  expect(products.items.some((item) => item.doc.title === "Safe")).toBe(false);
});

it("blocks ambiguous and unpublished target tags", async () => {
  await commitDocument("product_tag", "gift-a", { name: "Gift", slug: "gift-a", published: true });
  await commitDocument("product_tag", "gift-b", { name: "Gift", slug: "gift-b", published: true });
  await commitDocument("product_tag", "draft-tag", {
    name: "Draft tag",
    slug: "draft-tag",
    published: false,
  });
  for (const tag of ["Gift", "Draft tag"]) {
    const csv =
      "Type,SKU,Name,Published,Regular price,TanCommerce currency,Tags\nsimple,SAFE-TAG,Safe,1,10.00,USD," +
      tag;
    for (const name of ["tancommercePreviewProductsCsvImport", "tancommerceImportProductsCsv"]) {
      const response = await op(name, { token: staff, method: "POST", input: { csv } });
      expect(await response.json()).toMatchObject({
        result: { status: "invalid", errors: [{ field: "Tags" }] },
      });
    }
  }
});
