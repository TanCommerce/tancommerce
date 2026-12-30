import { getStorage } from "@tanstack/cms-core/server";
import { expect, it } from "vite-plus/test";
import { planWooProductCsv } from "../../../scripts/woocommerce-parity/migration-product-csv.mjs";
import { reconcileProductCsv } from "../../../scripts/woocommerce-parity/reconcile-product-csv.mjs";
import { op, staff, viewer } from "./checkout-fixture.ts";

it("imports only reviewed CMS media paths and reconciles the authorized export", async () => {
  const plan = planWooProductCsv(
    {
      woocommerceVersion: "11.4.1",
      currencyDecimals: { USD: 2 },
      imageMappings: [
        {
          sourceId: 1,
          sourceUrl: "https://shop.example/front.jpg",
          targetPath: "/api/media/front.jpg",
        },
        {
          sourceId: 2,
          sourceUrl: "https://shop.example/back.jpg",
          targetPath: "/api/media/back.jpg",
        },
      ],
      products: [
        {
          id: 1,
          type: "simple",
          sku: "MEDIA",
          name: "Media",
          slug: "migration-media",
          status: "publish",
          regular_price: "10.00",
          sale_price: "",
          description: "Media",
          virtual: false,
          catalog_visibility: "visible",
          tax_status: "taxable",
          tax_class: "",
          manage_stock: false,
          stock_status: "instock",
          backorders: "no",
          sold_individually: false,
          reviews_allowed: true,
          menu_order: 0,
          images: [
            { id: 1, src: "https://shop.example/front.jpg" },
            { id: 2, src: "https://shop.example/back.jpg" },
          ],
        },
      ],
    },
    { currency: "USD", priceBasis: "exclusive" },
  );
  expect(plan.diagnostics).toEqual([]);
  const input = { csv: plan.csv };
  const denied = await op("tancommerceImportProductsCsv", { token: viewer, method: "POST", input });
  expect(denied.status).not.toBe(200);
  const imported = await op("tancommerceImportProductsCsv", {
    token: staff,
    method: "POST",
    input,
  });
  expect(await imported.json()).toMatchObject({ result: { status: "imported", imported: 1 } });
  const storage = await getStorage();
  const products = await storage.queryDocuments({ collections: ["product"], publishedOnly: false });
  expect(products.items.find((row) => row.doc.title === "Media")?.doc).toMatchObject({
    image: "/api/media/front.jpg",
    galleryImages: [{ image: "/api/media/back.jpg" }],
  });
  const exported = await op("tancommerceExportProductsCsv", {
    token: staff,
    input: { skus: ["MEDIA"] },
  });
  expect(exported.status).toBe(200);
  expect(reconcileProductCsv(plan.csv, await exported.json()).reconciled).toBe(true);
  const clear = await op("tancommerceImportProductsCsv", {
    token: staff,
    method: "POST",
    input: {
      csv: "Type,SKU,Name,Published,Regular price,TanCommerce currency,Images\nsimple,MEDIA,Media,1,10.00,USD,",
      updateExisting: true,
    },
  });
  expect(await clear.json()).toMatchObject({ result: { status: "imported", updated: 1 } });
  const updated = await storage.queryDocuments({ collections: ["product"], publishedOnly: false });
  expect(updated.items.find((row) => row.doc.title === "Media")?.doc).toMatchObject({
    image: "",
    galleryImages: [],
  });
  const invalid = await op("tancommercePreviewProductsCsvImport", {
    token: staff,
    method: "POST",
    input: {
      csv: "Type,SKU,Name,Published,Regular price,TanCommerce currency,Images\nsimple,X,X,1,10,USD,https://shop.example/x.jpg",
    },
  });
  expect(await invalid.json()).toMatchObject({
    result: { status: "invalid", errors: [{ field: "Images" }] },
  });
});
