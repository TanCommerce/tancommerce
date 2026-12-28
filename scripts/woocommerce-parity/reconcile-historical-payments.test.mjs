import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { planHistoricalPaidOrders } from "./migration-historical-paid-orders.mjs";
import { reconcileHistoricalPayments } from "./reconcile-historical-payments.mjs";

function fixture() {
  const manifest = JSON.parse(
    readFileSync(new URL("./fixtures/historical-paid.json", import.meta.url), "utf8"),
  );
  const order = planHistoricalPaidOrders(manifest).request.orders[0];
  return {
    manifest,
    mappings: [{ sourceOrderId: 10, targetOrderId: "target-10" }],
    targets: [
      {
        orderId: "target-10",
        status: "paid",
        paymentStatus: "paid",
        currency: "USD",
        amount: 2400,
        paidAt: order.payment.paidAt,
        historicalPayment: order.payment,
      },
    ],
  };
}

void test("compares captured payments without claiming cutover", () => {
  const input = fixture();
  assert.equal(reconcileHistoricalPayments(input).matches, true);
  assert.equal(reconcileHistoricalPayments(input).canCutOver, false);
  for (const change of [
    (x) => (x.targets[0].amount = 2399),
    (x) => (x.targets[0].paymentStatus = "refunded"),
    (x) =>
      (x.targets[0].historicalPayment = { ...x.targets[0].historicalPayment, reference: "other" }),
    (x) => (x.targets = []),
    (x) => (x.mappings = []),
    (x) => x.targets.push({ ...x.targets[0], orderId: "extra" }),
  ]) {
    const input = fixture();
    change(input);
    assert.equal(reconcileHistoricalPayments(input).matches, false);
  }
  const duplicate = fixture();
  duplicate.targets.push(duplicate.targets[0]);
  assert.throws(() => reconcileHistoricalPayments(duplicate));
});
