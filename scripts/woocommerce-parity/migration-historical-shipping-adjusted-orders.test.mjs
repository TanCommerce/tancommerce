import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { planHistoricalShippingAdjustedOrders } from "./migration-historical-shipping-adjusted-orders.mjs";

function fixture(kind) {
  const manifest = JSON.parse(
    readFileSync(new URL("./fixtures/historical-paid.json", import.meta.url), "utf8"),
  );
  const order = manifest.source.orders[0];
  Object.assign(order, {
    status: "pending",
    date_paid: null,
    date_paid_gmt: null,
    transaction_id: "",
    payment_method: "",
    payment_method_title: "",
    shipping_total: "5.00",
    shipping_tax: "0",
    shipping_lines: [
      {
        method_id: "flat_rate",
        method_title: "Standard",
        instance_id: 3,
        total: "5.00",
        total_tax: "0",
        taxes: [],
        meta_data: [],
      },
    ],
  });
  const discount = kind !== "tax";
  const tax = kind !== "discount";
  if (discount) {
    Object.assign(order, {
      discount_total: "2.40",
      discount_tax: tax ? "0.24" : "0",
      coupon_lines: [{ code: "save10", discount: "2.40", discount_tax: tax ? "0.24" : "0" }],
    });
    order.line_items[0].total = "21.60";
    manifest.couponRules = [
      {
        sourceCode: "save10",
        targetCode: "SAVE10",
        discountType: "percent",
        ruleRevision: 3,
        freeShipping: false,
      },
    ];
  }
  if (tax) {
    const amount = discount ? "2.16" : "2.40";
    Object.assign(order, {
      total_tax: amount,
      tax_lines: [{ rate_id: 4, tax_total: amount, shipping_tax_total: "0", compound: false }],
    });
    Object.assign(order.line_items[0], {
      tax_class: "",
      subtotal_tax: "2.40",
      total_tax: amount,
      taxes: [{ id: 4, subtotal: "2.40", total: amount }],
    });
    manifest.taxRates = [{ sourceRateId: 4, targetRateId: "rate-1" }];
    manifest.taxClasses = [{ targetVariantId: "sand", sourceTaxClass: "", targetTaxClass: "" }];
  }
  order.total = kind === "tax" ? "31.40" : kind === "discount" ? "26.60" : "28.76";
  return manifest;
}

void test("plans unpaid shipping and adjustments and rejects inconsistent shipping evidence", () => {
  const current = fixture("discountTax");
  current.source.woocommerceVersion = "11.4.2";
  assert.equal(planHistoricalShippingAdjustedOrders(current).referenceVersion, "11.4.2");
  for (const kind of ["tax", "discount", "discountTax"]) {
    const input = fixture(kind);
    const plan = planHistoricalShippingAdjustedOrders(input);
    assert.equal(plan.canCutOver, false);
    assert.equal(plan.request.apply, false);
    assert.equal(plan.request.orders[0].shipping.amount, 500);
    assert.equal(Boolean(plan.request.orders[0].tax), kind !== "discount");
    assert.equal(Boolean(plan.request.orders[0].discount), kind !== "tax");
    for (const alter of [
      (order) => {
        order.shipping_tax = "0.50";
      },
      (order) => {
        order.shipping_lines[0].total = "4.99";
      },
      (order) => {
        order.shipping_lines[0].taxes = [{ id: 4, total: "0.50" }];
      },
      (order) => {
        order.total = "1.00";
      },
      (order) => {
        order.shipping_lines.push(order.shipping_lines[0]);
      },
    ]) {
      const changed = fixture(kind);
      alter(changed.source.orders[0]);
      assert.equal(planHistoricalShippingAdjustedOrders(changed).request, null);
    }
  }
});
