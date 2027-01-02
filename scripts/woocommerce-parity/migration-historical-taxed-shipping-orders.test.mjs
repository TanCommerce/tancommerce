import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { planHistoricalTaxedShippingOrders } from "./migration-historical-taxed-shipping-orders.mjs";

function fixture() {
  const input = JSON.parse(
    readFileSync(new URL("./fixtures/historical-paid.json", import.meta.url), "utf8"),
  );
  const order = input.source.orders[0];
  Object.assign(order, {
    status: "pending",
    date_paid: null,
    date_paid_gmt: null,
    transaction_id: "",
    payment_method: "",
    payment_method_title: "",
    total: "29.50",
    shipping_total: "5.00",
    shipping_tax: "0.50",
    total_tax: "0.50",
    shipping_lines: [
      {
        method_id: "flat_rate",
        method_title: "Standard",
        instance_id: 3,
        total: "5.00",
        total_tax: "0.50",
        taxes: [{ id: 4, total: "0.50", subtotal: "" }],
        meta_data: [],
      },
    ],
    tax_lines: [{ rate_id: 4, tax_total: "0", shipping_tax_total: "0.50", compound: false }],
  });
  Object.assign(order.line_items[0], { tax_class: "", taxes: [] });
  Object.assign(input, {
    taxRates: [{ sourceRateId: 4, targetRateId: "rate-1" }],
    taxClasses: [{ targetVariantId: "sand", sourceTaxClass: "", targetTaxClass: "" }],
    targetShippingTaxClass: "",
  });
  return input;
}

void test("reconciles shipping tax separately and rejects inconsistent or unmapped evidence", () => {
  const current = fixture();
  current.source.woocommerceVersion = "11.4.2";
  assert.equal(planHistoricalTaxedShippingOrders(current).referenceVersion, "11.4.2");
  const plan = planHistoricalTaxedShippingOrders(fixture());
  assert.equal(plan.request.apply, false);
  assert.deepEqual(plan.request.orders[0].tax.shipping, {
    taxClass: "",
    taxes: [{ rateId: "rate-1", amount: 50 }],
  });
  for (const alter of [
    (input) => {
      input.source.orders[0].shipping_tax = "0.51";
    },
    (input) => {
      input.source.orders[0].tax_lines[0].shipping_tax_total = "0.51";
    },
    (input) => {
      input.source.orders[0].tax_lines[0].compound = true;
    },
    (input) => {
      input.source.orders[0].shipping_lines[0].taxes.push({ id: 4, total: "0.50" });
    },
    (input) => {
      input.source.orders[0].shipping_lines[0].meta_data = [{ key: "extra" }];
    },
    (input) => {
      input.source.orders[0].total = "29.00";
    },
    (input) => {
      input.taxClasses[0].sourceTaxClass = "other";
    },
  ]) {
    const input = fixture();
    alter(input);
    assert.equal(planHistoricalTaxedShippingOrders(input).request, null);
  }
  const missing = fixture();
  missing.taxRates = [];
  assert.equal(planHistoricalTaxedShippingOrders(missing).request, null);
});
