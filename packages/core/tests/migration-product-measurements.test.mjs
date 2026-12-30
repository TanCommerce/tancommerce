import assert from "node:assert/strict";
import { it } from "vite-plus/test";
import { parseProductCsvImport } from "../src/product-csv-import.ts";
import { planWooProductCsv } from "../../../scripts/woocommerce-parity/migration-product-csv.mjs";
import { reconcileProductCsv } from "../../../scripts/woocommerce-parity/reconcile-product-csv.mjs";

function snapshot() {
  return {
    woocommerceVersion: "11.4.1",
    currencyDecimals: { USD: 2 },
    weightUnit: "lbs",
    dimensionUnit: "in",
    products: [
      {
        id: 1,
        type: "simple",
        sku: "MEASURE",
        name: "Parcel",
        slug: "parcel",
        status: "publish",
        regular_price: "10.00",
        sale_price: "",
        description: "Parcel",
        catalog_visibility: "visible",
        tax_status: "taxable",
        tax_class: "",
        virtual: false,
        manage_stock: false,
        stock_status: "instock",
        backorders: "no",
        sold_individually: false,
        reviews_allowed: true,
        menu_order: 0,
        weight: "2.5",
        dimensions: { length: "12", width: "8.25", height: "0" },
      },
    ],
  };
}

const options = { currency: "USD", priceBasis: "exclusive" };
it("emits source units and converts to the requested store units in the importer", () => {
  const plan = planWooProductCsv(snapshot(), options);
  assert.deepEqual(plan.diagnostics, []);
  assert.match(plan.csv, /Weight \(lbs\)/);
  assert.match(plan.csv, /Length \(in\)/);
  const parsed = parseProductCsvImport(plan.csv, undefined, "kg", [], "cm");
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.rows[0].weight, "1.133981");
  assert.deepEqual(parsed.rows[0].dimensions, { length: "30.48", width: "20.955", height: "0" });
});

it("rejects missing units, malformed values and unrecognized dimension fields", () => {
  for (const change of [
    (s) => {
      delete s.weightUnit;
    },
    (s) => {
      s.dimensionUnit = "ft";
    },
    (s) => {
      s.products[0].weight = "-1";
    },
    (s) => {
      s.products[0].dimensions.length = "1e3";
    },
    (s) => {
      s.products[0].dimensions.depth = "5";
    },
    (s) => {
      s.products[0].dimensions = [];
    },
  ]) {
    const input = snapshot();
    change(input);
    const plan = planWooProductCsv(input, options);
    assert.equal(plan.csv, null);
    assert.ok(plan.diagnostics[0].errors.includes("invalid_measurements_or_units"));
  }
});

it("detects changes to any exported measurement during reconciliation", () => {
  const plan = planWooProductCsv(snapshot(), options);
  const response = { csv: plan.csv, count: 1, unsupported: [], omissions: [] };
  assert.equal(reconcileProductCsv(plan.csv, response).reconciled, true);
  response.csv = response.csv.replace("2.5,12,8.25,0", "2.5,13,8.25,0");
  const report = reconcileProductCsv(plan.csv, response);
  assert.equal(report.reconciled, false);
  assert.deepEqual(report.differences[0].fields, ["dimensions"]);
});

it("rejects a weight that would disappear in the target unit", () => {
  const input = snapshot();
  input.weightUnit = "g";
  input.products[0].weight = "0.000001";
  const plan = planWooProductCsv(input, options);
  assert.deepEqual(plan.diagnostics, []);
  const parsed = parseProductCsvImport(plan.csv, undefined, "kg", [], "cm");
  assert.ok(parsed.errors.some((error) => error.field === "Weight (g)"));
});

it("requires explicit measurements for every product when columns are present", () => {
  const input = snapshot();
  input.products.push({ ...input.products[0], id: 2, sku: "OTHER", slug: "other" });
  delete input.products[1].weight;
  assert.equal(planWooProductCsv(input, options).csv, null);
  input.products[1].weight = "";
  delete input.products[1].dimensions;
  assert.equal(planWooProductCsv(input, options).csv, null);
  input.products[1].dimensions = { length: "", width: "", height: "" };
  assert.deepEqual(planWooProductCsv(input, options).diagnostics, []);
});
