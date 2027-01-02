import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { planHistoricalFeeOrders } from "./migration-historical-fee-orders.mjs";
import { planHistoricalPaidOrders } from "./migration-historical-paid-orders.mjs";

function fixture() {
  const input = JSON.parse(
    readFileSync(new URL("./fixtures/historical-paid.json", import.meta.url), "utf8"),
  );
  Object.assign(input.source.orders[0], {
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
    total: "27.00",
  });
  input.payments[0].capturedAmount = 2700;
  return input;
}

void test("plans captured and unpaid untaxed fees with exact totals", () => {
  const paid = planHistoricalPaidOrders(fixture());
  assert.deepEqual(paid.request.orders[0].fees, [{ id: "42", name: "Handling", amount: 300 }]);
  const input = fixture();
  Object.assign(input.source.orders[0], {
    status: "pending",
    date_paid: null,
    date_paid_gmt: null,
    transaction_id: "",
    payment_method: "",
    payment_method_title: "",
  });
  assert.deepEqual(
    planHistoricalFeeOrders(input).request.orders[0].fees,
    paid.request.orders[0].fees,
  );
  input.source.woocommerceVersion = "11.4.2";
  assert.equal(planHistoricalFeeOrders(input).referenceVersion, "11.4.2");
});

void test("rejects changed totals, taxable, duplicate, negative and annotated fees", () => {
  for (const change of [
    (order) => {
      order.total = "26.99";
    },
    (order) => {
      order.fee_lines[0].tax_status = "taxable";
    },
    (order) => {
      order.fee_lines[0].total_tax = "0.01";
    },
    (order) => {
      order.fee_lines[0].total = "-3.00";
    },
    (order) => {
      order.fee_lines[0].meta_data = [{ key: "custom" }];
    },
    (order) => {
      order.fee_lines.push({ ...order.fee_lines[0] });
    },
    (order) => {
      order.shipping_total = "1.00";
    },
  ]) {
    const input = fixture();
    const order = input.source.orders[0];
    Object.assign(order, {
      status: "pending",
      date_paid: null,
      date_paid_gmt: null,
      transaction_id: "",
      payment_method: "",
      payment_method_title: "",
    });
    change(order);
    assert.equal(planHistoricalFeeOrders(input).request, null);
  }
});

void test("reconciles shipping and fees together for pending and captured orders", () => {
  const input = fixture();
  const order = input.source.orders[0];
  Object.assign(order, {
    shipping_total: "5.00",
    shipping_tax: "0",
    total: "32.00",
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
  input.payments[0].capturedAmount = 3200;
  const paid = planHistoricalPaidOrders(input);
  assert.equal(paid.request.orders[0].shipping.amount, 500);
  assert.equal(paid.request.orders[0].fees[0].amount, 300);
  Object.assign(order, {
    status: "pending",
    date_paid: null,
    date_paid_gmt: null,
    transaction_id: "",
    payment_method: "",
    payment_method_title: "",
  });
  assert.deepEqual(
    planHistoricalFeeOrders(input).request.orders[0].shipping,
    paid.request.orders[0].shipping,
  );
  order.shipping_lines[0].total = "4.99";
  assert.equal(planHistoricalFeeOrders(input).request, null);
  order.shipping_lines[0].total = "5.00";
  order.total = "31.99";
  assert.equal(planHistoricalFeeOrders(input).request, null);
});
