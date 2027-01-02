import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  planHistoricalAdjustedRefundedOrders,
  planHistoricalRefundedOrders,
  planHistoricalShippingRefundedOrders,
} from "./migration-historical-refunded-orders.mjs";

function fixture(full = false) {
  const manifest = JSON.parse(
    readFileSync(new URL("./fixtures/historical-paid.json", import.meta.url), "utf8"),
  );
  const order = manifest.source.orders[0];
  order.status = full ? "refunded" : "processing";
  order.refunds = [{ id: 11, total: full ? "-24.00" : "-6.00" }];
  manifest.source.refunds = [
    {
      orderId: 10,
      data: {
        id: 11,
        amount: full ? "24.00" : "6.00",
        date_created_gmt: "2026-12-02T12:00:00",
        line_items: [],
        reason: "",
        meta_data: [],
      },
    },
  ];
  manifest.refundObservations = [
    {
      sourceOrderId: 10,
      sourceRefundId: 11,
      provider: "stripe",
      reference: "re_test_1",
      evidenceRef: "refund-verified-1",
      refundedAt: "2026-12-02T12:00:00.000Z",
      observedAt: "2026-12-03T12:00:00.000Z",
      amount: full ? 2400 : 600,
      currency: "USD",
      status: "succeeded",
    },
  ];
  return manifest;
}

void test("plans full and partial amount-only refunds with independent evidence", () => {
  for (const full of [false, true]) {
    const plan = planHistoricalRefundedOrders(fixture(full));
    assert.equal(plan.canCutOver, false);
    assert.equal(plan.request.apply, false);
    assert.equal(plan.request.orders[0].refund.amount, full ? 2400 : 600);
  }
  const current = fixture();
  current.source.woocommerceVersion = "11.4.2";
  const plan = planHistoricalRefundedOrders(current);
  assert.equal(plan.referenceVersion, "11.4.2");
  assert.equal(plan.canCutOver, false);
  assert.equal(plan.request.orders[0].refund.amount, 600);
});

function adjustedFixture(kind) {
  const manifest = fixture();
  const order = manifest.source.orders[0];
  const discount = kind !== "tax";
  const tax = kind !== "discount";
  if (discount) {
    order.discount_total = "2.40";
    order.discount_tax = tax ? "0.24" : "0";
    order.coupon_lines = [{ code: "save10", discount: "2.40", discount_tax: order.discount_tax }];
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
    order.total_tax = amount;
    order.tax_lines = [{ rate_id: 4, tax_total: amount, shipping_tax_total: "0", compound: false }];
    Object.assign(order.line_items[0], {
      tax_class: "",
      subtotal_tax: "2.40",
      total_tax: amount,
      taxes: [{ id: 4, subtotal: "2.40", total: amount }],
    });
    manifest.taxRates = [{ sourceRateId: 4, targetRateId: "rate-1" }];
    manifest.taxClasses = [{ targetVariantId: "sand", sourceTaxClass: "", targetTaxClass: "" }];
  }
  order.total = kind === "tax" ? "26.40" : kind === "discount" ? "21.60" : "23.76";
  manifest.payments[0].capturedAmount = kind === "tax" ? 2640 : kind === "discount" ? 2160 : 2376;
  return manifest;
}

void test("plans exclusive tax and coupon refunds with complete independent evidence", () => {
  for (const kind of ["tax", "discount", "discountTax"]) {
    const manifest = adjustedFixture(kind);
    const plan = planHistoricalAdjustedRefundedOrders(manifest);
    assert.equal(plan.canCutOver, false);
    assert.equal(plan.request.orders[0].refund.amount, 600);
    assert.equal(Boolean(plan.request.orders[0].tax), kind !== "discount");
    assert.equal(Boolean(plan.request.orders[0].discount), kind !== "tax");
    assert.throws(() => planHistoricalRefundedOrders(manifest));
    manifest.payments[0].capturedAmount += 1;
    assert.throws(() => planHistoricalAdjustedRefundedOrders(manifest));
  }
  assert.throws(() => planHistoricalAdjustedRefundedOrders(fixture()));
  const invalid = adjustedFixture("discountTax");
  invalid.taxRates = [];
  assert.throws(() => planHistoricalAdjustedRefundedOrders(invalid));
  const current = adjustedFixture("discountTax");
  current.source.woocommerceVersion = "11.4.2";
  assert.equal(planHistoricalAdjustedRefundedOrders(current).referenceVersion, "11.4.2");
});

void test("rejects missing, changed, unsupported or unverified refund evidence", () => {
  for (const change of [
    (m) => (m.refundObservations = []),
    (m) => (m.refundObservations[0].amount = 601),
    (m) => (m.refundObservations[0].provider = "other"),
    (m) => (m.refundObservations[0].status = "pending"),
    (m) => (m.refundObservations[0].refundedAt = "2026-11-01T12:00:00.000Z"),
    (m) => (m.source.refunds[0].data.line_items = [{ id: 1 }]),
    (m) => (m.source.refunds[0].data.reason = "Damaged"),
    (m) => (m.source.orders[0].status = "refunded"),
    (m) => (m.source.orders[0].shipping_total = "1.00"),
  ]) {
    const manifest = fixture();
    change(manifest);
    assert.throws(() => planHistoricalRefundedOrders(manifest));
  }
});

function shippingFixture() {
  const manifest = fixture();
  const order = manifest.source.orders[0];
  order.total = "29.00";
  order.shipping_total = "5.00";
  order.shipping_lines = [
    {
      method_id: "flat_rate",
      method_title: "Flat rate",
      instance_id: 1,
      total: "5.00",
      total_tax: "0",
      taxes: [],
      meta_data: [],
    },
  ];
  manifest.payments[0].capturedAmount = 2900;
  return manifest;
}

void test("plans shipping refunds only with matching shipping and capture evidence", () => {
  const manifest = shippingFixture();
  const plan = planHistoricalShippingRefundedOrders(manifest);
  assert.equal(plan.canCutOver, false);
  assert.equal(plan.request.orders[0].shipping.amount, 500);
  assert.equal(plan.request.orders[0].payment.capturedAmount, 2900);
  assert.throws(() => planHistoricalRefundedOrders(manifest));
  assert.throws(() => planHistoricalShippingRefundedOrders(fixture()));
  const current = shippingFixture();
  current.source.woocommerceVersion = "11.4.2";
  assert.equal(planHistoricalShippingRefundedOrders(current).referenceVersion, "11.4.2");
  for (const change of [
    (m) => (m.payments[0].capturedAmount = 2400),
    (m) => (m.source.orders[0].shipping_lines[0].total_tax = "1.00"),
    (m) => (m.source.orders[0].discount_total = "1.00"),
    (m) => (m.refundObservations[0].amount = 2901),
    (m) => (m.source.refunds[0].data.line_items = [{ id: 1 }]),
  ]) {
    const invalid = shippingFixture();
    change(invalid);
    assert.throws(() => planHistoricalShippingRefundedOrders(invalid));
  }
});
