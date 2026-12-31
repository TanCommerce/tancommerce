import assert from "node:assert/strict";
import { it } from "vite-plus/test";
import { parseProductCsvImport } from "../src/product-csv-import.ts";
import { planWooProductCsv } from "../../../scripts/woocommerce-parity/migration-product-csv.mjs";
import { reconcileProductCsv } from "../../../scripts/woocommerce-parity/reconcile-product-csv.mjs";

function snapshot() {
  const base = {
    type: "simple",
    status: "publish",
    regular_price: "10.00",
    sale_price: "",
    description: "Item",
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
    upsell_ids: [],
    cross_sell_ids: [],
  };
  return {
    woocommerceVersion: "11.4.1",
    currencyDecimals: { USD: 2 },
    products: [
      {
        ...base,
        id: 1,
        sku: "MUG",
        name: "Mug",
        slug: "mug",
        upsell_ids: [2],
        cross_sell_ids: [3],
      },
      { ...base, id: 2, sku: "LARGE", name: "Large", slug: "large" },
      { ...base, id: 3, sku: "SPOON", name: "Spoon", slug: "spoon" },
    ],
  };
}
const options = { currency: "USD", priceBasis: "exclusive" };

it("maps source links to SKUs and detects changed exports", () => {
  const plan = planWooProductCsv(snapshot(), options);
  assert.deepEqual(plan.diagnostics, []);
  const parsed = parseProductCsvImport(plan.csv, undefined, "kg");
  assert.deepEqual(parsed.rows[0].upsells, ["LARGE"]);
  assert.deepEqual(parsed.rows[0].crossSells, ["SPOON"]);
  const result = { csv: plan.csv, count: 3, unsupported: [], omissions: [] };
  assert.equal(reconcileProductCsv(plan.csv, result).reconciled, true);
  result.csv = result.csv.replace(",LARGE,SPOON", ",SPOON,LARGE");
  assert.deepEqual(reconcileProductCsv(plan.csv, result).differences[0].fields, [
    "upsells",
    "crossSells",
  ]);
});

it("rejects missing, duplicate, self, unsupported and unrepresentable links", () => {
  for (const change of [
    (s) => {
      s.products[0].upsell_ids = [99];
    },
    (s) => {
      s.products[0].upsell_ids = [2, 2];
    },
    (s) => {
      s.products[0].upsell_ids = [1];
    },
    (s) => {
      s.products[1].type = "variable";
    },
    (s) => {
      s.products[1].sku = "BAD,SKU";
    },
    (s) => {
      delete s.products[1].cross_sell_ids;
    },
  ]) {
    const input = snapshot();
    change(input);
    assert.equal(planWooProductCsv(input, options).csv, null);
  }
});

it("maps reviewed published variable parent references for simple products", () => {
  const source = snapshot();
  source.linkedProducts = [{ id: 30, type: "variable", status: "publish", sku: "VARIABLE" }];
  source.products[0].upsell_ids = [30];
  const plan = planWooProductCsv(source, options);
  assert.ok(plan.csv);
  assert.match(plan.csv, /VARIABLE/);
  source.linkedProducts[0].status = "draft";
  assert.throws(() => planWooProductCsv(source, options));
});
