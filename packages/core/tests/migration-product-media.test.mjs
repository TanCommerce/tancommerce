import assert from "node:assert/strict";
import { it } from "vite-plus/test";
import { parseProductCsvImport } from "../src/product-csv-import.ts";
import { parseProductMediaCsv, productMediaPaths } from "../src/product-media.ts";
import { planWooProductCsv } from "../../../scripts/woocommerce-parity/migration-product-csv.mjs";
import { reconcileProductCsv } from "../../../scripts/woocommerce-parity/reconcile-product-csv.mjs";

function snapshot() {
  return {
    woocommerceVersion: "11.4.1",
    currencyDecimals: { USD: 2 },
    imageMappings: [
      {
        sourceId: 11,
        sourceUrl: "https://shop.example/a.jpg",
        targetPath: "/api/media/a.jpg",
        sourceAlt: "Front",
        targetAltVerified: true,
      },
      { sourceId: 12, sourceUrl: "https://shop.example/b.jpg", targetPath: "/api/media/b.jpg" },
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
          { id: 12, src: "https://shop.example/b.jpg", position: 1, alt: "" },
          { id: 11, src: "https://shop.example/a.jpg", position: 0, alt: "Front" },
        ],
      },
    ],
  };
}
const options = { currency: "USD", priceBasis: "exclusive" };

it("maps reviewed media in source position order and reconciles the gallery", () => {
  const plan = planWooProductCsv(snapshot(), options);
  assert.deepEqual(plan.diagnostics, []);
  const parsed = parseProductCsvImport(plan.csv, undefined, "kg");
  assert.deepEqual(parsed.errors, []);
  assert.deepEqual(parsed.rows[0].images, ["/api/media/a.jpg", "/api/media/b.jpg"]);
  const response = { csv: plan.csv, count: 1, unsupported: [], omissions: [] };
  assert.equal(reconcileProductCsv(plan.csv, response).reconciled, true);
  response.csv = response.csv.replace("/api/media/b.jpg", "/api/media/c.jpg");
  assert.deepEqual(reconcileProductCsv(plan.csv, response).differences[0].fields, ["images"]);
});

it("rejects unreviewed, duplicate, changed and unsafe media", () => {
  for (const change of [
    (s) => {
      s.products[0].images[0].src = "https://other.example/b.jpg";
    },
    (s) => {
      s.products[0].images[0].id = 11;
    },
    (s) => {
      s.products[0].images[0].position = 0;
    },
    (s) => {
      delete s.products[0].images;
      s.products.push({ ...s.products[0], id: 2, sku: "OTHER", slug: "other", images: [] });
    },
    (s) => {
      s.imageMappings[0].targetAltVerified = false;
    },
    (s) => {
      s.imageMappings[0].targetPath = "/api/media/../private";
    },
  ]) {
    const input = snapshot();
    change(input);
    try {
      assert.equal(planWooProductCsv(input, options).csv, null);
    } catch (error) {
      assert.match(String(error), /Invalid or duplicate reviewed image mapping/);
    }
  }
  assert.equal(parseProductMediaCsv("https://shop.example/a.jpg"), null);
  assert.equal(parseProductMediaCsv("/api/media/a,/api/media/a"), null);
  assert.equal(productMediaPaths("", [{ image: "/api/media/a" }]), null);
});
