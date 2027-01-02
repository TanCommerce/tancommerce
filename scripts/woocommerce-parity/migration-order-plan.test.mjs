import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { planWooOrders } from "./migration-order-plan.mjs";

const cli = fileURLToPath(new URL("./migration-order-plan.mjs", import.meta.url));

function fixture() {
  return {
    snapshot: {
      woocommerceVersion: "11.4.1",
      currencyDecimals: { USD: 2 },
      orders: [
        {
          id: 10,
          status: "completed",
          customer_id: 7,
          currency: "USD",
          total: "12.00",
          discount_total: "0",
          discount_tax: "0",
          shipping_total: "0",
          shipping_tax: "0",
          total_tax: "0",
          prices_include_tax: false,
          refunds: [],
          fee_lines: [],
          shipping_lines: [],
          coupon_lines: [],
          billing: { email: "private@example.test" },
          line_items: [
            {
              product_id: 2,
              variation_id: 3,
              quantity: 2,
              subtotal: "12.00",
              total: "12.00",
              subtotal_tax: "0",
              total_tax: "0",
            },
          ],
        },
      ],
    },
    mapping: {
      variants: [{ productId: 2, variationId: 3, targetVariantId: "target-variant" }],
      customers: [{ sourceId: 7, targetId: "target-customer" }],
    },
  };
}

void test("plans exact unadjusted amounts without copying customer or payment data", () => {
  const { snapshot, mapping } = fixture();
  const plan = planWooOrders(snapshot, mapping);
  assert.equal(plan.canCutOver, false);
  assert.deepEqual(plan.orders, [
    {
      sourceOrderId: 10,
      sourceStatus: "completed",
      customerId: "target-customer",
      currency: "USD",
      total: 1200,
      items: [{ variantId: "target-variant", quantity: 2, unitAmount: 600 }],
    },
  ]);
  assert.doesNotMatch(JSON.stringify(plan), /private@example|billing/);
});

void test("plans bounded 11.4.2 orders with independent matching financial evidence", () => {
  const { snapshot, mapping } = fixture();
  snapshot.woocommerceVersion = "11.4.2";
  const plan = planWooOrders(snapshot, mapping);
  assert.equal(plan.referenceVersion, "11.4.2");
  assert.equal(plan.canCutOver, false);
  assert.equal(plan.orders.length, 1);
  mapping.orders = [
    {
      sourceOrderId: 10,
      sourceStatus: "completed",
      targetOrderId: "target-order",
      expectedStatus: "fulfilled",
    },
  ];
  const financialEvidence = [
    {
      orderId: "target-order",
      status: "fulfilled",
      currency: "USD",
      amount: 1200,
      items: [{ variantId: "target-variant", quantity: 2, unitAmount: 600 }],
      pricing: {
        currency: "USD",
        subtotal: 1200,
        payableAmount: 1200,
        adjustments: { shipping: 0, discount: 0, tax: 0, fees: [] },
      },
    },
  ];
  const verified = planWooOrders(snapshot, mapping, { financialEvidence });
  assert.equal(verified.referenceVersion, "11.4.2");
  assert.equal(verified.orders[0].financials.subtotal, 1200);
  assert.equal(verified.canCutOver, false);
  assert.equal(planWooOrders(snapshot, mapping, { financialEvidence: [] }).orders, null);
});

void test("plans a bounded 11.4.2 adjusted order after exact target reconciliation", () => {
  const { snapshot, mapping } = fixture();
  snapshot.woocommerceVersion = "11.4.2";
  const order = snapshot.orders[0];
  Object.assign(order, {
    total: "27.50",
    discount_total: "2.00",
    discount_tax: "0.20",
    shipping_total: "5.00",
    shipping_tax: "0.50",
    total_tax: "2.50",
    refunds: [],
    fee_lines: [{ name: "Handling", total: "2.00", total_tax: "0.20" }],
    shipping_lines: [{ total: "5.00", total_tax: "0.50" }],
    coupon_lines: [{ discount: "2.00", discount_tax: "0.20" }],
  });
  Object.assign(order.line_items[0], {
    subtotal: "20.00",
    total: "18.00",
    subtotal_tax: "2.00",
    total_tax: "1.80",
  });
  mapping.orders = [
    {
      sourceOrderId: 10,
      sourceStatus: "completed",
      targetOrderId: "target-order",
      expectedStatus: "fulfilled",
    },
  ];
  const target = {
    orderId: "target-order",
    status: "fulfilled",
    currency: "USD",
    amount: 2750,
    items: [{ variantId: "target-variant", quantity: 2, unitAmount: 1000 }],
    pricing: {
      currency: "USD",
      subtotal: 2000,
      payableAmount: 2750,
      adjustments: {
        shipping: 500,
        discount: 200,
        tax: 250,
        fees: [{ name: "Handling", amount: 200, taxAmount: 20 }],
        taxBreakdown: {
          priceBasis: "exclusive",
          lines: [{ variantId: "target-variant", taxAmount: 180 }],
          shipping: { taxAmount: 50 },
          taxAmount: 250,
        },
      },
      coupon: { discount: 200, lineDiscounts: [{ variantId: "target-variant", amount: 200 }] },
    },
  };
  const plan = planWooOrders(snapshot, mapping, { financialEvidence: [target] });
  assert.equal(plan.referenceVersion, "11.4.2");
  assert.equal(plan.canCutOver, false);
  assert.equal(plan.orders[0].financials.shipping, 500);
  assert.equal(plan.orders[0].financials.discount, 200);
  assert.equal(plan.orders[0].financials.tax, 250);
  assert.equal(plan.orders[0].financials.fees, 200);
});

void test("blocks the entire plan for adjustments, missing mappings and inconsistent amounts", () => {
  for (const change of [
    (order) => {
      order.total_tax = "1.00";
    },
    (order) => {
      order.refunds.push({ id: 1 });
    },
    (order) => {
      order.customer_id = 8;
    },
    (order) => {
      order.line_items[0].variation_id = 4;
    },
    (order) => {
      order.total = "13.00";
    },
    (order) => {
      order.line_items[0].quantity = 0;
    },
    (order) => {
      order.line_items[0].total = "12.01";
      order.total = "12.01";
    },
  ]) {
    const { snapshot, mapping } = fixture();
    change(snapshot.orders[0]);
    const plan = planWooOrders(snapshot, mapping);
    assert.equal(plan.orders, null);
    assert.ok(plan.diagnostics[0].errors.length);
  }
});

void test("rejects duplicate source orders and conflicting target mappings", () => {
  const { snapshot, mapping } = fixture();
  snapshot.orders.push(snapshot.orders[0]);
  assert.equal(planWooOrders(snapshot, mapping).orders, null);
  mapping.variants.push({ productId: 4, variationId: 0, targetVariantId: "target-variant" });
  assert.throws(() => planWooOrders(snapshot, mapping), /Duplicate variant/);
});

void test("CLI signals blocked and invalid input without writing target data", () => {
  const dir = mkdtempSync(join(tmpdir(), "woo-order-plan-"));
  try {
    const { snapshot, mapping } = fixture();
    const source = join(dir, "source.json");
    const map = join(dir, "map.json");
    writeFileSync(source, JSON.stringify(snapshot));
    writeFileSync(map, JSON.stringify(mapping));
    assert.equal(spawnSync(process.execPath, [cli, source, map]).status, 0);
    snapshot.orders[0].shipping_total = "1.00";
    writeFileSync(source, JSON.stringify(snapshot));
    assert.equal(spawnSync(process.execPath, [cli, source, map]).status, 1);
    writeFileSync(source, "{");
    assert.equal(spawnSync(process.execPath, [cli, source, map]).status, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
