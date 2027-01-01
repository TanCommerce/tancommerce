import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { previewWooMigration } from "./migration-preview.mjs";

const cli = fileURLToPath(new URL("./migration-preview.mjs", import.meta.url));

function snapshot() {
  return {
    woocommerceVersion: "11.4.1",
    currencyDecimals: { USD: 2, JPY: 0 },
    products: [
      { id: 1, type: "simple", name: "Mug", sku: "MUG" },
      { id: 2, type: "variable", name: "Shirt", sku: "SHIRT" },
    ],
    variations: [{ parentId: 2, data: { id: 3 } }],
    customers: [{ id: 4, email: "private@example.test" }],
    orders: [
      {
        id: 5,
        currency: "USD",
        status: "completed",
        customer_id: 4,
        total: "12.34",
        discount_total: "1.00",
        shipping_total: "2.00",
        total_tax: "0.34",
        line_items: [{ product_id: 2, variation_id: 3, quantity: 1 }],
      },
      {
        id: 6,
        currency: "JPY",
        status: "processing",
        customer_id: 0,
        total: "500",
        discount_total: "0",
        shipping_total: "0",
        total_tax: "0",
        line_items: [{ product_id: 1, variation_id: 0, quantity: 1 }],
      },
    ],
    refunds: [{ orderId: 5, data: { id: 7, amount: "2.34" } }],
  };
}

void test("previews identities, relationships and exact per-currency money without private fields", () => {
  const report = previewWooMigration(snapshot());
  assert.equal(report.canCutOver, false);
  assert.deepEqual(report.counts.orders, { source: 2, planned: 2, unmapped: 0 });
  assert.deepEqual(report.sourceMoney, report.plannedMoney);
  assert.deepEqual(report.plannedMoney.USD, {
    total: 1234,
    discount_total: 100,
    shipping_total: 200,
    total_tax: 34,
    refunds: 234,
  });
  assert.equal(report.plannedMoney.JPY.total, 500);
  assert.doesNotMatch(JSON.stringify(report), /private@example|SHIRT|MUG/);
});

void test("reports the reviewed WooCommerce 11.4.2 source version", () => {
  const input = snapshot();
  input.woocommerceVersion = "11.4.2";
  const report = previewWooMigration(input);
  assert.equal(report.referenceVersion, "11.4.2");
  assert.equal(report.canCutOver, false);
  assert.equal(report.counts.customers.planned, 1);
});

void test("reports duplicate identities, invalid links and excess refund amounts", () => {
  const input = snapshot();
  input.products.push({ id: 8, type: "simple", name: "Duplicate", sku: "MUG" });
  input.refunds.push({ orderId: 5, data: { id: 9, amount: "20.00" } });
  const report = previewWooMigration(input);
  assert.deepEqual(report.counts.products, { source: 3, planned: 1, unmapped: 2 });
  assert.deepEqual(report.rows.orders[1].errors, ["invalid_line_reference_or_quantity"]);
  assert.deepEqual(report.rows.refunds[0].errors, ["refunds_exceed_order"]);
  assert.equal(report.sourceMoney.JPY.total, 500);
  assert.equal(report.plannedMoney.JPY, undefined);
  assert.ok(report.blockers.includes("unmapped_records"));
});

void test("rejects duplicate IDs, malformed money and variation parent mismatches", () => {
  const input = snapshot();
  input.variations.push({ parentId: 1, data: { id: 3 } });
  input.orders[0].total = "12.345";
  input.customers.push({ id: 4 });
  const report = previewWooMigration(input);
  assert.deepEqual(report.rows.variations[0].errors, ["duplicate_id"]);
  assert.deepEqual(report.rows.customers[0].errors, ["duplicate_id"]);
  assert.ok(report.rows.orders[0].errors.includes("invalid_currency_or_amount"));
  assert.ok(report.rows.orders[0].errors.includes("unknown_customer"));
  assert.ok(report.rows.orders[0].errors.includes("invalid_line_reference_or_quantity"));
});

void test("requires the separate refund records referenced by an order", () => {
  const input = snapshot();
  input.orders[0].refunds = [{ id: 7 }, { id: 10 }];
  const report = previewWooMigration(input);
  assert.deepEqual(report.rows.orders[0].errors, ["missing_refund_records"]);
  assert.deepEqual(report.rows.refunds[0].errors, ["unknown_or_unmapped_order"]);
  input.refunds.push({ orderId: 5, data: { id: 10, amount: "1.00" } });
  assert.equal(previewWooMigration(input).counts.orders.planned, 2);
});

void test("requires the pinned version and explicit currency precision", () => {
  const input = snapshot();
  input.woocommerceVersion = "11.3.2";
  assert.throws(() => previewWooMigration(input), /11\.4\.1/);
  input.woocommerceVersion = "11.4.2";
  assert.equal(previewWooMigration(input).referenceVersion, "11.4.2");
  input.woocommerceVersion = "11.5.0";
  assert.throws(() => previewWooMigration(input), /11\.4\.1 or 11\.4\.2/);
  input.woocommerceVersion = "11.4.1";
  input.currencyDecimals.USD = -1;
  assert.throws(() => previewWooMigration(input), /currency decimal/);
  delete input.currencyDecimals.USD;
  assert.ok(
    previewWooMigration(input).rows.orders[0].errors.includes("invalid_currency_or_amount"),
  );
});

void test("CLI reads stdin without writing and returns distinct validation exit codes", () => {
  const input = snapshot();
  const output = execFileSync(process.execPath, [cli], { input: JSON.stringify(input) });
  assert.equal(JSON.parse(output).canCutOver, false);
  input.orders[0].line_items[0].variation_id = 999;
  const unmapped = spawnSync(process.execPath, [cli], { input: JSON.stringify(input) });
  assert.equal(unmapped.status, 1);
  assert.equal(JSON.parse(unmapped.stdout).counts.orders.unmapped, 1);
  const invalid = spawnSync(process.execPath, [cli], { input: "private malformed input" });
  assert.equal(invalid.status, 2);
  assert.doesNotMatch(invalid.stderr.toString(), /private malformed input/);
});
