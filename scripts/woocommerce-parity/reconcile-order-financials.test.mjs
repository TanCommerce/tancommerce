import assert from "node:assert/strict";
import { test } from "node:test";
import { reconcileOrderFinancials } from "./reconcile-order-financials.mjs";

function fixture() {
  return {
    source: {
      woocommerceVersion: "11.4.1",
      currencyDecimals: { USD: 2 },
      orders: [
        {
          id: 10,
          prices_include_tax: false,
          status: "processing",
          currency: "USD",
          total: "27.50",
          discount_total: "2.00",
          discount_tax: "0.20",
          shipping_total: "5.00",
          shipping_tax: "0.50",
          total_tax: "2.50",
          refunds: [],
          line_items: [
            {
              product_id: 2,
              variation_id: 0,
              quantity: 2,
              subtotal: "20.00",
              total: "18.00",
              subtotal_tax: "2.00",
              total_tax: "1.80",
            },
          ],
          shipping_lines: [{ total: "5.00", total_tax: "0.50" }],
          fee_lines: [{ name: "Handling", total: "2.00", total_tax: "0.20" }],
          coupon_lines: [{ discount: "2.00", discount_tax: "0.20" }],
        },
      ],
    },
    mappings: {
      variants: [{ productId: 2, variationId: 0, targetVariantId: "variant-1" }],
      orders: [
        {
          sourceOrderId: 10,
          sourceStatus: "processing",
          targetOrderId: "order-1",
          expectedStatus: "processing",
        },
      ],
    },
    targets: [
      {
        orderId: "order-1",
        currency: "USD",
        amount: 2750,
        status: "processing",
        items: [{ variantId: "variant-1", quantity: 2, unitAmount: 1000 }],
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
              lines: [{ variantId: "variant-1", taxAmount: 180 }],
              shipping: { taxAmount: 50 },
              taxAmount: 250,
            },
          },
          coupon: { discount: 200, lineDiscounts: [{ variantId: "variant-1", amount: 200 }] },
        },
      },
    ],
  };
}

void test("compares exclusive discounts, shipping, fees and allocated tax", () => {
  const report = reconcileOrderFinancials(fixture());
  assert.equal(report.matches, true, JSON.stringify(report));
  assert.equal(report.canCutOver, false);
});

void test("reconciles reviewed adjusted order fields from WooCommerce 11.4.2", () => {
  const input = fixture();
  input.source.woocommerceVersion = "11.4.2";
  const report = reconcileOrderFinancials(input);
  assert.equal(report.referenceVersion, "11.4.2");
  assert.equal(report.matches, true, JSON.stringify(report));
  assert.equal(report.canCutOver, false);
});

void test("blocks inconsistent source and target financial evidence", () => {
  for (const change of [
    (f) => (f.source.orders[0].total = "27.51"),
    (f) => (f.source.orders[0].prices_include_tax = true),
    (f) => (f.source.orders[0].discount_tax = "0"),
    (f) => (f.source.orders[0].fee_lines[0].total = "-2.00"),
    (f) => (f.source.orders[0].refunds = [{ id: 1 }]),
    (f) => (f.targets[0].pricing.adjustments.taxBreakdown.priceBasis = "inclusive"),
    (f) => (f.targets[0].pricing.adjustments.taxBreakdown.lines[0].taxAmount = 179),
    (f) => (f.targets[0].pricing.coupon.lineDiscounts[0].amount = 199),
    (f) => (f.targets[0].pricing.adjustments.fees[0].name = "Other"),
    (f) => (f.targets[0].items[0].unitAmount = 999),
    (f) => (f.mappings.orders[0].sourceStatus = "completed"),
    (f) => f.targets.push({ ...f.targets[0], orderId: "extra" }),
  ]) {
    const input = fixture();
    change(input);
    assert.equal(reconcileOrderFinancials(input).matches, false);
  }
});

void test("requires unique identities and a nonempty source", () => {
  const input = fixture();
  input.mappings.variants.push(input.mappings.variants[0]);
  assert.throws(() => reconcileOrderFinancials(input));
  const empty = fixture();
  empty.source.orders = [];
  empty.mappings.orders = [];
  empty.targets = [];
  assert.equal(reconcileOrderFinancials(empty).matches, false);
});
