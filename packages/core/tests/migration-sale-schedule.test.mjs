import assert from "node:assert/strict";
import { it } from "vite-plus/test";
import { activeSalePrice } from "../src/sale-pricing.ts";
import { parseProductCsvImport } from "../src/product-csv-import.ts";
import { planWooProductCsv } from "../../../scripts/woocommerce-parity/migration-product-csv.mjs";

function snapshot() {
  return {
    woocommerceVersion: "11.4.1",
    currencyDecimals: { USD: 2 },
    storeTimeZone: "America/New_York",
    products: [
      {
        id: 1,
        type: "simple",
        sku: "SALE",
        name: "Sale",
        slug: "sale",
        status: "publish",
        regular_price: "10.00",
        sale_price: "8.00",
        description: "Sale",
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
        date_on_sale_from: "2026-03-08T00:00:00",
        date_on_sale_to: "2026-03-08T23:59:59",
        date_on_sale_from_gmt: "2026-03-08T05:00:00",
        date_on_sale_to_gmt: "2026-03-09T03:59:59",
      },
    ],
  };
}
const options = { currency: "USD", priceBasis: "exclusive" };

it("maps whole local days across a daylight-saving transition", () => {
  const plan = planWooProductCsv(snapshot(), options);
  assert.deepEqual(plan.diagnostics, []);
  const parsed = parseProductCsvImport(plan.csv, undefined, "kg");
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.rows[0].saleStartsOn, "2026-03-08");
  assert.equal(parsed.rows[0].saleEndsOn, "2026-03-08");
  assert.equal(parsed.rows[0].saleTimeZone, "America/New_York");
});

it("rejects partial days, conflicting UTC, missing zones and incomplete snapshots", () => {
  for (const change of [
    (s) => {
      s.products[0].date_on_sale_from = "2026-03-08T12:00:00";
    },
    (s) => {
      s.products[0].date_on_sale_to = "2026-03-08T00:00:00";
    },
    (s) => {
      s.products[0].date_on_sale_to_gmt = "2026-03-09T04:59:59";
    },
    (s) => {
      delete s.storeTimeZone;
    },
    (s) => {
      s.storeTimeZone = "Not/AZone";
    },
    (s) => {
      delete s.products[0].date_on_sale_to;
    },
    (s) => {
      s.products[0].sale_price = "";
    },
  ]) {
    const input = snapshot();
    change(input);
    const plan = planWooProductCsv(input, options);
    assert.equal(plan.csv, null);
    assert.ok(plan.diagnostics[0].errors.includes("unsupported_sale_schedule"));
  }
});

it("preserves sale boundaries through the 23-hour local day", () => {
  const plan = planWooProductCsv(snapshot(), options);
  const [row] = parseProductCsvImport(plan.csv, undefined, "kg").rows;
  const priceAt = (instant) =>
    activeSalePrice({
      regularPrice: 1000,
      enabled: true,
      salePrice: row.salePriceCents,
      startsOn: row.saleStartsOn,
      endsOn: row.saleEndsOn,
      timeZone: row.saleTimeZone,
      now: Date.parse(instant),
    });
  assert.equal(priceAt("2026-03-08T04:59:59Z"), null);
  assert.equal(priceAt("2026-03-08T05:00:00Z"), 800);
  assert.equal(priceAt("2026-03-09T03:59:59Z"), 800);
  assert.equal(priceAt("2026-03-09T04:00:00Z"), null);
});
