import assert from "node:assert/strict";
import { test } from "node:test";
import { planHistoricalGuestOrders } from "./migration-historical-guest-orders.mjs";

function fixture() {
  return {
    sourceKey: "woo-test",
    source: {
      woocommerceVersion: "11.4.1",
      currencyDecimals: { USD: 2 },
      orders: [
        {
          id: 10,
          status: "pending",
          customer_id: 0,
          currency: "USD",
          total: "24.00",
          discount_total: "0",
          discount_tax: "0",
          shipping_tax: "0",
          shipping_total: "0",
          total_tax: "0",
          refunds: [],
          fee_lines: [],
          shipping_lines: [],
          coupon_lines: [],
          prices_include_tax: false,
          date_created_gmt: "2026-12-01T12:00:00",
          date_paid: null,
          date_paid_gmt: null,
          transaction_id: "",
          payment_method: "",
          payment_method_title: "",
          billing: { email: "guest@example.test", first_name: "" },
          shipping: {},
          line_items: [
            {
              product_id: 2,
              variation_id: 0,
              quantity: 2,
              subtotal: "24.00",
              total: "24.00",
              subtotal_tax: "0",
              total_tax: "0",
              meta_data: [],
            },
          ],
        },
      ],
    },
    mappings: {
      variants: [{ productId: 2, variationId: 0, targetVariantId: "sand" }],
      customers: [],
    },
  };
}

void test("prepares only explicitly unpaid guest orders for native preview", () => {
  const plan = planHistoricalGuestOrders(fixture());
  assert.deepEqual(plan.request, {
    sourceKey: "woo-test",
    apply: false,
    orders: [
      {
        sourceId: 10,
        placedAt: "2026-12-01T12:00:00.000Z",
        currency: "USD",
        customerEmail: "guest@example.test",
        items: [{ variantId: "sand", quantity: 2, unitAmount: 1200 }],
      },
    ],
  });
  assert.equal(plan.canCutOver, false);
});

void test("blocks payments, accounts, adjustments and unmapped private data", () => {
  for (const change of [
    (order) => (order.customer_id = 7),
    (order) => (order.status = "processing"),
    (order) => (order.date_paid = "2026-12-01T12:00:00"),
    (order) => (order.transaction_id = "paid-ref"),
    (order) => (order.payment_method = "stripe"),
    (order) => (order.billing.address_1 = "Private street"),
    (order) => (order.shipping.city = "City"),
    (order) => (order.customer_note = "Leave at door"),
    (order) => (order.meta_data = [{ key: "x" }]),
    (order) => (order.line_items[0].meta_data = [{ key: "x" }]),
    (order) => (order.date_created_gmt = "2026-02-30T12:00:00"),
    (order) => (order.total_tax = "1.00"),
  ]) {
    const input = fixture();
    change(input.source.orders[0]);
    assert.equal(planHistoricalGuestOrders(input).request, null);
  }
});
