import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { planHistoricalUntaxedFeeRefundedOrders } from "./migration-historical-refunded-orders.mjs";
import { planHistoricalRefundGroups } from "./migration-historical-refund-groups.mjs";
import { reconcileHistoricalPayments } from "./reconcile-historical-payments.mjs";

function fixture(withShipping = false) {
  const input = JSON.parse(
    readFileSync(new URL("./fixtures/historical-paid.json", import.meta.url), "utf8"),
  );
  const order = input.source.orders[0];
  Object.assign(order, {
    total: withShipping ? "32.00" : "27.00",
    refunds: [{ id: 11, total: "-6.00" }],
    fee_lines: [
      {
        id: 42,
        name: "Handling",
        total: "3.00",
        total_tax: "0",
        tax_status: "none",
        taxes: [],
        meta_data: [],
      },
    ],
  });
  if (withShipping) {
    Object.assign(order, {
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
  }
  input.payments[0].capturedAmount = withShipping ? 3200 : 2700;
  input.source.refunds = [
    {
      orderId: 10,
      data: {
        id: 11,
        amount: "6.00",
        date_created_gmt: "2026-12-02T12:00:00",
        line_items: [],
        reason: "",
        meta_data: [],
      },
    },
  ];
  input.refundObservations = [
    {
      sourceOrderId: 10,
      sourceRefundId: 11,
      provider: "stripe",
      reference: "re_test_1",
      evidenceRef: "refund-verified-1",
      refundedAt: "2026-12-02T12:00:00.000Z",
      observedAt: "2026-12-03T12:00:00.000Z",
      amount: 600,
      currency: "USD",
      status: "succeeded",
    },
  ];
  return input;
}

void test("plans and reconciles untaxed fees with amount-only refunds and optional shipping", () => {
  for (const shipping of [false, true]) {
    const manifest = fixture(shipping);
    const order = planHistoricalUntaxedFeeRefundedOrders(manifest).request.orders[0];
    assert.equal(order.refund.amount, 600);
    assert.equal(Boolean(order.shipping), shipping);
    assert.equal(planHistoricalRefundGroups(manifest)[0].kind, "untaxed_fees");
    const target = {
      orderId: "target-10",
      status: "partially_refunded",
      paymentStatus: "partially_refunded",
      currency: "USD",
      amount: order.payment.capturedAmount,
      paidAt: order.payment.paidAt,
      historicalPayment: order.payment,
      historicalRefund: order.refund,
      historicalShipping: order.shipping,
      pricing: {
        adjustments: {
          fees: order.fees.map((fee) => ({ ...fee, taxable: false, taxAmount: 0, taxes: [] })),
        },
      },
    };
    const comparison = {
      manifest,
      mappings: [{ sourceOrderId: 10, targetOrderId: "target-10" }],
      targets: [target],
    };
    assert.equal(reconcileHistoricalPayments(comparison).matches, true);
    target.pricing.adjustments.fees[0].amount++;
    assert.equal(reconcileHistoricalPayments(comparison).matches, false);
  }
  const current = fixture(false);
  current.source.woocommerceVersion = "11.4.2";
  assert.equal(planHistoricalUntaxedFeeRefundedOrders(current).referenceVersion, "11.4.2");
});

void test("rejects altered refund evidence and taxable or adjusted fee orders", () => {
  for (const alter of [
    (input) => {
      input.refundObservations[0].status = "pending";
    },
    (input) => {
      input.payments[0].capturedAmount--;
    },
    (input) => {
      input.source.orders[0].fee_lines[0].tax_status = "taxable";
    },
    (input) => {
      input.source.orders[0].discount_total = "1.00";
    },
  ]) {
    const input = fixture();
    alter(input);
    assert.throws(() => planHistoricalUntaxedFeeRefundedOrders(input));
  }
});
