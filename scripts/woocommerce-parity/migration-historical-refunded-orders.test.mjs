import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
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
