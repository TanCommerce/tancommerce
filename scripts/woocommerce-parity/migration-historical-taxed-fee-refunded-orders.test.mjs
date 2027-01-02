import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { planHistoricalRefundGroups } from "./migration-historical-refund-groups.mjs";
import { reconcileHistoricalPayments } from "./reconcile-historical-payments.mjs";
import { planHistoricalTaxedFeeRefundedOrders } from "./migration-historical-refunded-orders.mjs";

function fixture() {
  const input = JSON.parse(
    readFileSync(new URL("./fixtures/historical-paid.json", import.meta.url), "utf8"),
  );
  const order = input.source.orders[0];
  Object.assign(order, {
    total: "27.30",
    total_tax: "0.30",
    refunds: [{ id: 11, total: "-6.00" }],
    fee_lines: [
      {
        id: 42,
        name: "Handling",
        total: "3.00",
        total_tax: "0.30",
        tax_status: "taxable",
        tax_class: "fee",
        taxes: [{ id: 4, total: "0.30" }],
        meta_data: [],
      },
    ],
    tax_lines: [{ rate_id: 4, tax_total: "0.30", shipping_tax_total: "0", compound: false }],
  });
  Object.assign(order.line_items[0], { tax_class: "", taxes: [] });
  Object.assign(input, {
    taxRates: [{ sourceRateId: 4, targetRateId: "rate-1" }],
    taxClasses: [{ targetVariantId: "sand", sourceTaxClass: "", targetTaxClass: "" }],
    feeTaxClasses: [{ sourceTaxClass: "fee", targetTaxClass: "fee" }],
  });
  input.payments[0].capturedAmount = 2730;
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

void test("plans a verified amount-only refund with exclusive fee taxes", () => {
  const input = fixture();
  const plan = planHistoricalTaxedFeeRefundedOrders(input);
  assert.equal(plan.canCutOver, false);
  assert.equal(plan.request.apply, false);
  assert.equal(plan.request.orders[0].refund.amount, 600);
  assert.equal(plan.request.orders[0].taxedFees.fees[0].taxes[0].amount, 30);
  input.source.orders[0].status = "refunded";
  input.source.orders[0].refunds[0].total = "-27.30";
  input.source.refunds[0].data.amount = "27.30";
  input.refundObservations[0].amount = 2730;
  assert.equal(planHistoricalTaxedFeeRefundedOrders(input).request.orders[0].refund.amount, 2730);
  const current = fixture();
  current.source.woocommerceVersion = "11.4.2";
  assert.equal(planHistoricalTaxedFeeRefundedOrders(current).referenceVersion, "11.4.2");
});

void test("rejects mismatched refund, capture, tax and itemized evidence", () => {
  for (const alter of [
    (input) => {
      input.refundObservations[0].status = "pending";
    },
    (input) => {
      input.refundObservations[0].amount = 601;
    },
    (input) => {
      input.payments[0].capturedAmount = 2729;
    },
    (input) => {
      input.source.orders[0].tax_lines[0].compound = true;
    },
    (input) => {
      input.source.refunds[0].data.line_items = [{ id: 1 }];
    },
    (input) => {
      input.feeTaxClasses = [];
    },
  ]) {
    const input = fixture();
    alter(input);
    assert.throws(() => planHistoricalTaxedFeeRefundedOrders(input));
  }
});

void test("plans refunds with fee tax, shipping tax and coupon allocations together", () => {
  const input = fixture();
  const order = input.source.orders[0];
  Object.assign(order, {
    total: "32.59",
    total_tax: "2.99",
    shipping_total: "5.00",
    shipping_tax: "0.50",
    discount_total: "2.40",
    discount_tax: "0.24",
    coupon_lines: [{ code: "save10", discount: "2.40", discount_tax: "0.24" }],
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
    tax_lines: [{ rate_id: 4, tax_total: "2.49", shipping_tax_total: "0.50", compound: false }],
  });
  order.fee_lines[0].total_tax = "0.33";
  order.fee_lines[0].taxes[0].total = "0.33";
  Object.assign(order.line_items[0], {
    total: "21.60",
    subtotal_tax: "2.40",
    total_tax: "2.16",
    taxes: [{ id: 4, subtotal: "2.40", total: "2.16" }],
  });
  Object.assign(input, {
    targetShippingTaxClass: "",
    couponRules: [
      {
        sourceCode: "save10",
        targetCode: "SAVE10",
        discountType: "percent",
        ruleRevision: 3,
        freeShipping: false,
      },
    ],
  });
  input.payments[0].capturedAmount = 3259;
  const planned = planHistoricalTaxedFeeRefundedOrders(input).request.orders[0];
  assert.equal(planned.tax.shipping.taxes[0].amount, 50);
  assert.equal(planned.tax.lines[0].taxes[0].amount, 216);
  assert.equal(planned.taxedFees.fees[0].taxes[0].amount, 33);
  assert.equal(planned.discount.lineDiscounts[0].amount, 240);
  assert.equal(planned.refund.amount, 600);
});

void test("groups and verifies actual fee tax evidence for historical refunds", () => {
  const manifest = fixture();
  const groups = planHistoricalRefundGroups(manifest);
  assert.equal(groups[0].kind, "taxed_fees");
  const order = groups[0].plan.request.orders[0];
  const target = {
    orderId: "target-10",
    status: "partially_refunded",
    paymentStatus: "partially_refunded",
    currency: "USD",
    amount: 2730,
    paidAt: order.payment.paidAt,
    historicalPayment: order.payment,
    historicalRefund: order.refund,
    pricing: {
      adjustments: {
        fees: structuredClone(order.taxedFees.fees),
        taxBreakdown: { lines: structuredClone(order.taxedFees.lines) },
      },
    },
  };
  const comparison = {
    manifest,
    mappings: [{ sourceOrderId: 10, targetOrderId: "target-10" }],
    targets: [target],
  };
  assert.equal(reconcileHistoricalPayments(comparison).matches, true);
  target.pricing.adjustments.fees[0].taxes[0].amount = 31;
  assert.deepEqual(reconcileHistoricalPayments(comparison).rows[0].differences, [
    "fee_tax_evidence",
  ]);
});
