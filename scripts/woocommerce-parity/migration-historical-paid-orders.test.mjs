import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { planHistoricalPaidOrders } from "./migration-historical-paid-orders.mjs";

function paidManifest() {
  return JSON.parse(
    readFileSync(new URL("./fixtures/historical-paid.json", import.meta.url), "utf8"),
  );
}

void test("plans only independently captured unadjusted historical orders", () => {
  const plan = planHistoricalPaidOrders(paidManifest());
  assert.equal(plan.canCutOver, false);
  assert.equal(plan.request.orders[0].payment.capturedAmount, 2400);
  assert.equal(plan.request.orders[0].account, null);
  assert.equal(plan.request.apply, false);
});

void test("rejects inconsistent, missing, duplicate and adjusted evidence", () => {
  for (const change of [
    (m) => (m.payments = []),
    (m) => (m.payments[0].capturedAmount = 2399),
    (m) => (m.payments[0].sourceTransactionId = "other"),
    (m) => (m.payments[0].paidAt = "2026-11-01T12:01:00.000Z"),
    (m) => (m.payments[0].observedAt = "2026-11-01T12:01:00.000Z"),
    (m) => (m.source.orders[0].refunds = [{ id: 1 }]),
    (m) => (m.source.orders[0].discount_total = "1.00"),
    (m) => (m.source.orders[0].customer_id = 7),
    (m) => (m.source.orders[0].status = "completed"),
    (m) => (m.source.orders[0].date_paid = "not-a-date"),
  ]) {
    const manifest = paidManifest();
    change(manifest);
    try {
      assert.equal(planHistoricalPaidOrders(manifest).request, null);
    } catch (error) {
      assert.match(error.message, /Invalid or duplicate payment observation/);
    }
  }
  const duplicate = paidManifest();
  duplicate.payments.push({ ...duplicate.payments[0], sourceOrderId: 11 });
  assert.throws(() => planHistoricalPaidOrders(duplicate));
});

void test("requires explicit one-to-one ownership for paid account orders", () => {
  const manifest = paidManifest();
  manifest.source.orders[0].customer_id = 7;
  manifest.mappings.customers = [{ sourceId: 7, targetId: "customer-7" }];
  manifest.accountOwners = [
    { sourceCustomerId: 7, targetCustomerId: "customer-7", shopperOwner: "shopper:first" },
  ];
  assert.deepEqual(
    planHistoricalPaidOrders(manifest).request.orders[0].account,
    manifest.accountOwners[0],
  );
  manifest.accountOwners[0].targetCustomerId = "customer-other";
  assert.equal(planHistoricalPaidOrders(manifest).request, null);
  manifest.accountOwners.push({ ...manifest.accountOwners[0] });
  assert.equal(planHistoricalPaidOrders(manifest).request, null);
});

void test("plans a single untaxed shipping charge with matching captured total", () => {
  const manifest = paidManifest();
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
  assert.deepEqual(planHistoricalPaidOrders(manifest).request.orders[0].shipping, {
    methodId: "flat_rate",
    methodTitle: "Flat rate",
    instanceId: "1",
    amount: 500,
  });
  order.shipping_lines[0].total_tax = "1.00";
  assert.equal(planHistoricalPaidOrders(manifest).request, null);
});
