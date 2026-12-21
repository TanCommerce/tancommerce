import { expect, it } from "vite-plus/test";
import {
  buildProductSalesDailyTotals,
  buildProductSalesReport,
} from "../src/product-sales-report.ts";

it("returns currency-separated daily totals using the store time zone", () => {
  const dailyTotals = buildProductSalesDailyTotals({
    startDate: "2026-12-20",
    endDate: "2026-12-21",
    timeZone: "America/Los_Angeles",
    orders: [
      {
        orderId: "order-dec-20",
        placedAt: "2026-12-21T01:00:00.000Z",
        status: "processing",
        paymentStatus: "paid",
        currency: "USD",
        refundedAmount: 0,
        items: [{ variantId: "mug-blue", quantity: 2, unitAmount: 2500 }],
        pricingSnapshot: {
          currency: "USD",
          adjustments: { discount: 500 },
          coupon: { discount: 500, lineDiscounts: [{ variantId: "mug-blue", amount: 500 }] },
        },
        refundLedger: { orderId: "order-dec-20", entries: [] },
      },
      {
        orderId: "order-dec-21",
        placedAt: "2026-12-21T12:00:00.000Z",
        status: "paid",
        paymentStatus: "paid",
        currency: "EUR",
        refundedAmount: 0,
        items: [{ variantId: "teapot", quantity: 1, unitAmount: 1300 }],
        pricingSnapshot: { currency: "EUR" },
        refundLedger: { orderId: "order-dec-21", entries: [] },
      },
    ],
  });

  expect(dailyTotals).toEqual([
    { date: "2026-12-20", currency: "USD", itemsSold: 2, netSales: 4500, orders: 1 },
    { date: "2026-12-21", currency: "EUR", itemsSold: 1, netSales: 1300, orders: 1 },
  ]);
});

it("groups category sales by currency, expands parent categories, and counts orders and products once", () => {
  const report = buildProductSalesReport({
    startDate: "2026-12-20",
    endDate: "2026-12-20",
    timeZone: "UTC",
    categoriesByVariant: new Map([
      ["mug-blue", { productId: "mug", categoryIds: ["ceramics", "home"] }],
      ["mug-white", { productId: "mug", categoryIds: ["ceramics", "home"] }],
      ["bowl", { productId: "bowl", categoryIds: ["ceramics"] }],
    ]),
    orders: [
      {
        orderId: "order-usd",
        placedAt: "2026-12-20T10:00:00.000Z",
        status: "processing",
        paymentStatus: "paid",
        currency: "USD",
        refundedAmount: 0,
        items: [
          { variantId: "mug-blue", quantity: 2, unitAmount: 1000 },
          { variantId: "mug-white", quantity: 1, unitAmount: 500 },
        ],
        pricingSnapshot: { currency: "USD" },
        refundLedger: { orderId: "order-usd", entries: [] },
      },
      {
        orderId: "order-eur",
        placedAt: "2026-12-20T11:00:00.000Z",
        status: "paid",
        paymentStatus: "paid",
        currency: "EUR",
        refundedAmount: 0,
        items: [{ variantId: "bowl", quantity: 3, unitAmount: 200 }],
        pricingSnapshot: { currency: "EUR" },
        refundLedger: { orderId: "order-eur", entries: [] },
      },
    ],
  });

  expect(report.categoryItems).toEqual([
    {
      categoryId: "ceramics",
      currency: "EUR",
      products: 1,
      itemsSold: 3,
      netSales: 600,
      orders: 1,
    },
    {
      categoryId: "ceramics",
      currency: "USD",
      products: 1,
      itemsSold: 3,
      netSales: 2500,
      orders: 1,
    },
    {
      categoryId: "home",
      currency: "USD",
      products: 1,
      itemsSold: 3,
      netSales: 2500,
      orders: 1,
    },
  ]);
});

it("reports product units and net sales after saved coupon allocation", () => {
  const report = buildProductSalesReport({
    startDate: "2026-12-20",
    endDate: "2026-12-20",
    timeZone: "UTC",
    orders: [
      {
        orderId: "order-1",
        placedAt: "2026-12-20T10:00:00.000Z",
        status: "processing",
        paymentStatus: "paid",
        currency: "USD",
        refundedAmount: 0,
        items: [{ variantId: "mug-blue", quantity: 2, unitAmount: 2500 }],
        pricingSnapshot: {
          currency: "USD",
          subtotal: 5000,
          payableAmount: 4500,
          adjustments: { discount: 500 },
          coupon: {
            discount: 500,
            lineDiscounts: [{ variantId: "mug-blue", amount: 500 }],
          },
        },
        refundLedger: { orderId: "order-1", entries: [] },
      },
    ],
  });

  expect(report).toEqual({
    startDate: "2026-12-20",
    endDate: "2026-12-20",
    timeZone: "UTC",
    dateBasis: "order_placement",
    refundAttribution: "original_order_placement",
    ordersIncluded: 1,
    ordersMissingSalesSnapshot: 0,
    ordersMissingRefundAllocation: 0,
    complete: true,
    totalsByCurrency: [{ currency: "USD", itemsSold: 2, netSales: 4500, orders: 1 }],
    items: [{ variantId: "mug-blue", currency: "USD", itemsSold: 2, netSales: 4500, orders: 1 }],
  });
});

it("subtracts allocated item refunds from units and net sales", () => {
  const report = buildProductSalesReport({
    startDate: "2026-12-20",
    endDate: "2026-12-20",
    timeZone: "UTC",
    orders: [
      {
        orderId: "order-refunded",
        placedAt: "2026-12-20T10:00:00.000Z",
        status: "partially_refunded",
        paymentStatus: "partially_refunded",
        currency: "USD",
        refundedAmount: 2250,
        items: [{ variantId: "mug-blue", quantity: 2, unitAmount: 2500 }],
        pricingSnapshot: {
          currency: "USD",
          subtotal: 5000,
          payableAmount: 4500,
          adjustments: { discount: 500 },
          coupon: {
            discount: 500,
            lineDiscounts: [{ variantId: "mug-blue", amount: 500 }],
          },
        },
        refundLedger: {
          orderId: "order-refunded",
          entries: [
            {
              requestId: "f01cbf0a-418b-42e2-99f2-e20432cfd403",
              digest: "a".repeat(64),
              actor: "staff-1",
              amount: 2250,
              currency: "USD",
              components: {
                items: [
                  { variantId: "mug-blue", quantity: 1, amount: 2250, taxAmount: 0, taxes: [] },
                ],
                fees: [],
              },
              status: "recorded",
              externalReference: "refund-1",
              createdAt: 1_797_769_200_000,
            },
          ],
        },
      },
    ],
  });

  expect(report.items).toEqual([
    { variantId: "mug-blue", currency: "USD", itemsSold: 1, netSales: 2250, orders: 1 },
  ]);
  expect(report.totalsByCurrency).toEqual([
    { currency: "USD", itemsSold: 1, netSales: 2250, orders: 1 },
  ]);
});

it("uses saved tax-exclusive merchandise values for tax-inclusive catalog prices", () => {
  const report = buildProductSalesReport({
    startDate: "2026-12-20",
    endDate: "2026-12-20",
    timeZone: "UTC",
    orders: [
      {
        orderId: "order-inclusive-tax",
        placedAt: "2026-12-20T10:00:00.000Z",
        status: "processing",
        paymentStatus: "paid",
        currency: "USD",
        refundedAmount: 0,
        items: [{ variantId: "mug-blue", quantity: 2, unitAmount: 1200 }],
        pricingSnapshot: {
          currency: "USD",
          subtotal: 2400,
          payableAmount: 2200,
          adjustments: {
            discount: 200,
            taxBreakdown: {
              priceBasis: "inclusive",
              lines: [
                {
                  variantId: "mug-blue",
                  amount: 2200,
                  netAmount: 2000,
                  taxes: [{ rateId: "standard", amount: 200 }],
                  taxAmount: 200,
                  grossAmount: 2200,
                },
              ],
            },
          },
          coupon: {
            discount: 200,
            lineDiscounts: [{ variantId: "mug-blue", amount: 200 }],
          },
        },
        refundLedger: { orderId: "order-inclusive-tax", entries: [] },
      },
    ],
  });

  expect(report.items).toEqual([
    { variantId: "mug-blue", currency: "USD", itemsSold: 2, netSales: 2000, orders: 1 },
  ]);
});

it("marks amount-only refunds incomplete instead of guessing their product allocation", () => {
  const report = buildProductSalesReport({
    startDate: "2026-12-20",
    endDate: "2026-12-20",
    timeZone: "UTC",
    orders: [
      {
        orderId: "order-unallocated-refund",
        placedAt: "2026-12-20T10:00:00.000Z",
        status: "partially_refunded",
        paymentStatus: "partially_refunded",
        currency: "USD",
        refundedAmount: 500,
        items: [{ variantId: "mug-blue", quantity: 2, unitAmount: 2500 }],
        pricingSnapshot: {
          currency: "USD",
          subtotal: 5000,
          payableAmount: 5000,
          adjustments: { discount: 0 },
        },
        refundLedger: {
          orderId: "order-unallocated-refund",
          entries: [
            {
              requestId: "f01cbf0a-418b-42e2-99f2-e20432cfd403",
              digest: "b".repeat(64),
              actor: "staff-1",
              amount: 500,
              currency: "USD",
              status: "recorded",
              externalReference: "refund-2",
              createdAt: 1_797_769_200_000,
            },
          ],
        },
      },
    ],
  });

  expect(report).toMatchObject({
    ordersIncluded: 0,
    ordersMissingSalesSnapshot: 0,
    ordersMissingRefundAllocation: 1,
    complete: false,
    totalsByCurrency: [],
    items: [],
  });
});

it("keeps authorized and unpaid orders out of sales until payment is confirmed", () => {
  const report = buildProductSalesReport({
    startDate: "2026-12-20",
    endDate: "2026-12-20",
    timeZone: "UTC",
    orders: [
      {
        orderId: "order-authorized",
        placedAt: "2026-12-20T10:00:00.000Z",
        status: "on-hold",
        paymentStatus: "authorized",
        currency: "USD",
        refundedAmount: 0,
        items: [{ variantId: "mug-blue", quantity: 1, unitAmount: 2500 }],
        pricingSnapshot: { currency: "USD", adjustments: { discount: 0 } },
        refundLedger: { orderId: "order-authorized", entries: [] },
      },
      {
        orderId: "order-unpaid",
        placedAt: "2026-12-20T11:00:00.000Z",
        status: "pending",
        paymentStatus: "unpaid",
        currency: "USD",
        refundedAmount: 0,
        items: [{ variantId: "mug-blue", quantity: 1, unitAmount: 2500 }],
        pricingSnapshot: { currency: "USD", adjustments: { discount: 0 } },
        refundLedger: { orderId: "order-unpaid", entries: [] },
      },
    ],
  });

  expect(report).toMatchObject({
    ordersIncluded: 0,
    ordersMissingSalesSnapshot: 0,
    complete: true,
    totalsByCurrency: [],
    items: [],
  });
});

it("marks legacy refund totals without product allocations as incomplete", () => {
  const report = buildProductSalesReport({
    startDate: "2026-12-20",
    endDate: "2026-12-20",
    timeZone: "UTC",
    orders: [
      {
        orderId: "legacy-refund",
        placedAt: "2026-12-20T10:00:00.000Z",
        status: "partially_refunded",
        paymentStatus: "partially_refunded",
        currency: "USD",
        refundedAmount: 500,
        items: [{ variantId: "mug-blue", quantity: 1, unitAmount: 2500 }],
        pricingSnapshot: { currency: "USD", adjustments: { discount: 0 } },
        refundLedger: undefined,
      },
    ],
  });

  expect(report).toMatchObject({
    ordersIncluded: 0,
    ordersMissingRefundAllocation: 1,
    complete: false,
    totalsByCurrency: [],
    items: [],
  });
});

it("marks a missing taxed product breakdown incomplete instead of including tax in net sales", () => {
  const report = buildProductSalesReport({
    startDate: "2026-12-20",
    endDate: "2026-12-20",
    timeZone: "UTC",
    orders: [
      {
        orderId: "taxed-order-without-lines",
        placedAt: "2026-12-20T10:00:00.000Z",
        status: "processing",
        paymentStatus: "paid",
        currency: "USD",
        refundedAmount: 0,
        items: [{ variantId: "mug-blue", quantity: 1, unitAmount: 2700 }],
        pricingSnapshot: {
          currency: "USD",
          adjustments: { discount: 0, tax: 200 },
        },
        refundLedger: { orderId: "taxed-order-without-lines", entries: [] },
      },
    ],
  });

  expect(report).toMatchObject({
    ordersIncluded: 0,
    ordersMissingSalesSnapshot: 1,
    complete: false,
    totalsByCurrency: [],
    items: [],
  });
});
