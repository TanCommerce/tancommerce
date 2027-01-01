import assert from "node:assert/strict";
import { test } from "node:test";
import { planWooProductCsv } from "./migration-product-csv.mjs";
import { reconcileProductCsv } from "./reconcile-product-csv.mjs";

function fixture() {
  return {
    source: {
      woocommerceVersion: "11.4.1",
      currencyDecimals: { USD: 2 },
      products: [
        {
          id: 1,
          type: "simple",
          sku: "MUG",
          name: "Mug",
          slug: "mug",
          status: "publish",
          regular_price: "12.00",
          sale_price: "",
          mpn: "",
          global_unique_id: "00012345678905",
          catalog_visibility: "visible",
          description: "Ceramic",
          tax_status: "taxable",
          tax_class: "",
          manage_stock: true,
          stock_quantity: 3,
          stock_status: "instock",
          backorders: "no",
          low_stock_amount: null,
          virtual: false,
          sold_individually: false,
          reviews_allowed: true,
          menu_order: 0,
        },
      ],
    },
    options: { currency: "USD", priceBasis: "exclusive" },
  };
}

void test("maps and reconciles numeric simple-product GTINs without losing zeros", () => {
  const { source, options } = fixture();
  const plan = planWooProductCsv(source, options);
  assert.deepEqual(plan.diagnostics, []);
  assert.match(plan.csv, /00012345678905/);
  const target = { csv: plan.csv, count: 1, unsupported: [], omissions: [] };
  assert.equal(reconcileProductCsv(plan.csv, target).reconciled, true);
  target.csv = target.csv.replace("00012345678905", "12345678");
  assert.equal(reconcileProductCsv(plan.csv, target).reconciled, false);
  source.woocommerceVersion = "11.4.2";
  assert.equal(planWooProductCsv(source, options).csv, plan.csv);
  source.woocommerceVersion = "11.4.1";
  source.products[0].global_unique_id = "ABC123";
  assert.equal(planWooProductCsv(source, options).csv, null);
  source.products[0].global_unique_id = "00012345678905";
  source.products.push({ ...source.products[0], id: 2, sku: "MUG-2", slug: "mug-2" });
  assert.equal(planWooProductCsv(source, options).csv, null);
});
