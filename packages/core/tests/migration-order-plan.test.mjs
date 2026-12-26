import { expect, it } from "vite-plus/test";
import { planWooOrders } from "../../../scripts/woocommerce-parity/migration-order-plan.mjs";

it("maps a bounded Woo order to target variant quantities and exact minor units", () => {
  const snapshot = {
    woocommerceVersion: "11.4.1",
    currencyDecimals: { USD: 2 },
    orders: [
      {
        id: 1,
        status: "processing",
        customer_id: 0,
        currency: "USD",
        total: "9.99",
        discount_total: "0",
        shipping_total: "0",
        total_tax: "0",
        refunds: [],
        fee_lines: [],
        shipping_lines: [],
        coupon_lines: [],
        line_items: [
          {
            product_id: 2,
            variation_id: 0,
            quantity: 3,
            subtotal: "9.99",
            total: "9.99",
            subtotal_tax: "0",
            total_tax: "0",
          },
        ],
      },
    ],
  };
  const mapping = {
    variants: [{ productId: 2, variationId: 0, targetVariantId: "variant-2" }],
    customers: [],
  };
  expect(planWooOrders(snapshot, mapping).orders).toEqual([
    {
      sourceOrderId: 1,
      sourceStatus: "processing",
      customerId: null,
      currency: "USD",
      total: 999,
      items: [{ variantId: "variant-2", quantity: 3, unitAmount: 333 }],
    },
  ]);
  snapshot.orders[0].total_tax = "0.01";
  expect(planWooOrders(snapshot, mapping)).toMatchObject({ canCutOver: false, orders: null });
});
