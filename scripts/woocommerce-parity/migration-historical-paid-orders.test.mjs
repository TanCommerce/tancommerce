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

void test("plans a bounded 11.4.2 paid order only with matching independent capture evidence", () => {
  const manifest = paidManifest();
  manifest.source.woocommerceVersion = "11.4.2";
  const plan = planHistoricalPaidOrders(manifest);
  assert.equal(plan.referenceVersion, "11.4.2");
  assert.equal(plan.canCutOver, false);
  assert.equal(plan.request.orders[0].payment.capturedAmount, 2400);
  manifest.payments[0].capturedAmount = 2399;
  assert.equal(planHistoricalPaidOrders(manifest).request, null);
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

void test("plans exclusive paid tax only with mapped, balanced rate allocations", () => {
  const manifest = paidManifest();
  const order = manifest.source.orders[0];
  order.total = "26.40";
  order.total_tax = "2.40";
  order.tax_lines = [{ rate_id: 4, tax_total: "2.40", shipping_tax_total: "0", compound: false }];
  Object.assign(order.line_items[0], {
    tax_class: "",
    total_tax: "2.40",
    subtotal_tax: "2.40",
    taxes: [{ id: 4, subtotal: "2.40", total: "2.40" }],
  });
  manifest.taxRates = [{ sourceRateId: 4, targetRateId: "rate-1" }];
  manifest.taxClasses = [{ targetVariantId: "sand", sourceTaxClass: "", targetTaxClass: "" }];
  manifest.payments[0].capturedAmount = 2640;
  assert.deepEqual(planHistoricalPaidOrders(manifest).request.orders[0].tax, {
    lines: [{ variantId: "sand", taxClass: "", taxes: [{ rateId: "rate-1", amount: 240 }] }],
  });
  order.tax_lines[0].compound = true;
  assert.equal(planHistoricalPaidOrders(manifest).request, null);
});

void test("plans a verified coupon with or without exclusive tax", () => {
  for (const withTax of [false, true]) {
    const manifest = paidManifest();
    const order = manifest.source.orders[0];
    order.discount_total = "2.40";
    order.total = withTax ? "23.76" : "21.60";
    order.coupon_lines = [
      { code: "save10", discount: "2.40", discount_tax: withTax ? "0.24" : "0" },
    ];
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
    if (withTax) {
      order.discount_tax = "0.24";
      order.total_tax = "2.16";
      order.tax_lines = [
        { rate_id: 4, tax_total: "2.16", shipping_tax_total: "0", compound: false },
      ];
      Object.assign(order.line_items[0], {
        tax_class: "",
        subtotal_tax: "2.40",
        total_tax: "2.16",
        taxes: [{ id: 4, subtotal: "2.40", total: "2.16" }],
      });
      manifest.taxRates = [{ sourceRateId: 4, targetRateId: "rate-1" }];
      manifest.taxClasses = [{ targetVariantId: "sand", sourceTaxClass: "", targetTaxClass: "" }];
    }
    manifest.payments[0].capturedAmount = withTax ? 2376 : 2160;
    const plan = planHistoricalPaidOrders(manifest);
    assert.equal(plan.request.orders[0].discount.lineDiscounts[0].amount, 240);
    if (withTax) {
      assert.equal(plan.request.orders[0].tax.lines[0].taxes[0].amount, 216);
    }
    order.line_items[0].total = "21.61";
    assert.equal(planHistoricalPaidOrders(manifest).request, null);
  }
});
