import { expect, it } from "vite-plus/test";
import { buildCouponSalesReport } from "../src/coupon-sales-report.ts";
import { buildProductSalesReport } from "../src/product-sales-report.ts";
import { buildShippingRevenueReport } from "../src/shipping-revenue-report.ts";
import { buildOrderTaxReport } from "../src/tax-report.ts";

it("reconciles product, coupon, shipping, and tax reports to one saved checkout", () => {
  const orderId = "reconciliation-order";
  const orderDate = "2026-12-21T10:00:00.000Z";
  const refundLedger = { orderId, entries: [] };
  const pricingSnapshot = {
    currency: "USD",
    subtotal: 1000,
    payableAmount: 1265,
    adjustments: {
      discount: 100,
      shipping: 250,
      tax: 115,
      taxBreakdown: {
        lines: [
          {
            variantId: "mug-blue",
            amount: 900,
            netAmount: 900,
            taxes: [{ rateId: "standard", amount: 90 }],
            taxAmount: 90,
            grossAmount: 990,
          },
        ],
        shipping: {
          amount: 250,
          netAmount: 250,
          taxes: [{ rateId: "standard", amount: 25 }],
          taxAmount: 25,
          grossAmount: 275,
        },
        taxAmount: 115,
      },
    },
    coupon: {
      code: "SAVE100",
      discount: 100,
      lineDiscounts: [{ variantId: "mug-blue", amount: 100 }],
    },
  };
  const sharedOrder = {
    orderId,
    placedAt: orderDate,
    status: "processing",
    paymentStatus: "paid",
    currency: "USD",
    pricingSnapshot,
  };
  const range = { startDate: "2026-12-21", endDate: "2026-12-21", timeZone: "UTC" };

  const product = buildProductSalesReport({
    ...range,
    orders: [
      {
        ...sharedOrder,
        refundedAmount: 0,
        items: [{ variantId: "mug-blue", quantity: 1, unitAmount: 1000 }],
        refundLedger,
      },
    ],
  });
  const coupon = buildCouponSalesReport({ ...range, orders: [sharedOrder] });
  const shipping = buildShippingRevenueReport({
    ...range,
    orders: [
      {
        ...sharedOrder,
        refundedAmount: 0,
        refundLedger,
      },
    ],
  });
  const tax = buildOrderTaxReport({
    ...range,
    orders: [
      {
        ...sharedOrder,
        refundedAmount: 0,
      },
    ],
  });

  expect(product.totalsByCurrency).toEqual([
    { currency: "USD", itemsSold: 1, netSales: 900, orders: 1 },
  ]);
  expect(coupon.totalsByCurrency).toEqual([
    { currency: "USD", discountedOrders: 1, amountDiscounted: 100 },
  ]);
  expect(shipping.byCurrency).toEqual([
    {
      currency: "USD",
      shippingAmount: 250,
      recordedShippingRefundAmount: 0,
      netShippingAmount: 250,
    },
  ]);
  expect(tax.totalsByCurrency).toEqual([{ currency: "USD", taxAmount: 115 }]);

  const reportableNet =
    product.totalsByCurrency[0].netSales +
    shipping.byCurrency[0].netShippingAmount +
    tax.totalsByCurrency[0].taxAmount;
  expect(reportableNet).toBe(1265);
  expect(1000 - coupon.totalsByCurrency[0].amountDiscounted + 250 + 115).toBe(
    pricingSnapshot.payableAmount,
  );
});
