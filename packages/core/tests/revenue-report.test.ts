import { expect, it } from "vite-plus/test";
import { buildRevenueReport } from "../src/revenue-report.ts";

const baseOrder = {
  orderId: "order-1",
  placedAt: "2026-12-20T10:00:00.000Z",
  status: "paid",
  paymentStatus: "paid",
  currency: "USD",
  refundedAmount: 0,
  items: [{ quantity: 2 }],
  pricingSnapshot: {
    currency: "USD",
    subtotal: 10_000,
    adjustments: {
      discount: 1000,
      tax: 900,
      taxBreakdown: { taxAmount: 900 },
      shipping: 2000,
    },
    coupon: { code: "SAVE10", discount: 1000 },
  },
  refundLedger: { orderId: "order-1", entries: [] },
};
const range = { startDate: "2026-12-20", endDate: "2026-12-20", timeZone: "UTC" };

it("reconciles gross sales, coupon discounts, taxes, shipping, and total sales by currency", () => {
  const report = buildRevenueReport({
    ...range,
    orders: [
      baseOrder,
      {
        ...baseOrder,
        orderId: "order-2",
        currency: "EUR",
        pricingSnapshot: {
          currency: "EUR",
          subtotal: 2500,
          adjustments: { discount: 0, tax: 200, taxBreakdown: { taxAmount: 200 }, shipping: 500 },
        },
        refundLedger: { orderId: "order-2", entries: [] },
      },
    ],
  });
  expect(report).toMatchObject({
    dateBasis: "payment_recorded",
    refundDateBasis: "refund_event_date",
    complete: true,
    totalsByCurrency: [
      {
        currency: "EUR",
        orders: 1,
        itemsSold: 2,
        couponCount: 0,
        grossSales: 2500,
        returns: 0,
        coupons: 0,
        netSales: 2500,
        taxes: 200,
        shipping: 500,
        totalSales: 3200,
      },
      {
        currency: "USD",
        orders: 1,
        itemsSold: 2,
        couponCount: 1,
        grossSales: 10_000,
        returns: 0,
        coupons: 1000,
        netSales: 9000,
        taxes: 900,
        shipping: 2000,
        totalSales: 11_900,
      },
    ],
  });
});

it("includes fee amounts in revenue while keeping fee tax in the tax total", () => {
  const report = buildRevenueReport({
    ...range,
    orders: [
      {
        ...baseOrder,
        pricingSnapshot: {
          ...baseOrder.pricingSnapshot,
          adjustments: {
            ...baseOrder.pricingSnapshot.adjustments,
            tax: 950,
            taxBreakdown: { taxAmount: 950 },
            fees: [{ amount: 500, taxAmount: 50 }],
          },
        },
      },
    ],
  });

  expect(report.totalsByCurrency).toMatchObject([
    {
      currency: "USD",
      complete: true,
      grossSales: 10_500,
      coupons: 1000,
      netSales: 9500,
      taxes: 950,
      shipping: 2000,
      totalSales: 12_450,
      ordersWithUnsupportedFees: 0,
    },
  ]);
});

it("returns coupon-segment totals and selected-period rows", () => {
  const report = buildRevenueReport({
    ...range,
    segmentBy: "coupon",
    orders: [
      baseOrder,
      {
        ...baseOrder,
        orderId: "order-2",
        items: [{ quantity: 3 }],
        pricingSnapshot: {
          currency: "USD",
          subtotal: 8000,
          adjustments: { discount: 1000, tax: 0, taxBreakdown: { taxAmount: 0 }, shipping: 0 },
          coupons: [
            { code: "save10", discount: 500 },
            { code: "SAVE5", discount: 500 },
          ],
        },
        refundLedger: { orderId: "order-2", entries: [] },
      },
    ],
  });

  expect(report.totalsByCurrency).toMatchObject([
    { currency: "USD", orders: 2, itemsSold: 5, couponCount: 2, coupons: 2000 },
  ]);
  expect(report.segments).toMatchObject([
    {
      segmentId: "SAVE10",
      segmentLabel: "SAVE10",
      totalsByCurrency: [
        {
          currency: "USD",
          orders: 3,
          itemsSold: 8,
          couponCount: 2,
          grossSales: 26_000,
          coupons: 2000,
          netSales: 23_000,
        },
      ],
    },
    {
      segmentId: "SAVE5",
      segmentLabel: "SAVE5",
      totalsByCurrency: [
        {
          currency: "USD",
          orders: 2,
          itemsSold: 6,
          couponCount: 2,
          grossSales: 16_000,
          coupons: 1000,
          netSales: 14_000,
        },
      ],
    },
  ]);
  expect(report.totalsByInterval[0]?.segments).toHaveLength(2);
  expect(report.totalsByInterval[0]?.segments?.[0]?.totalsByCurrency).toMatchObject([
    { currency: "USD", orders: 3, coupons: 2000 },
  ]);
});

it("segments eligible Revenue rows by saved product identity", () => {
  const report = buildRevenueReport({
    ...range,
    interval: "day",
    segmentBy: "product",
    orders: [
      {
        ...baseOrder,
        items: [
          { variantId: "variant-mug", productId: "product-mug", quantity: 1, unitAmount: 1000 },
          {
            variantId: "variant-carafe",
            productId: "product-carafe",
            quantity: 2,
            unitAmount: 2000,
          },
        ],
        pricingSnapshot: {
          currency: "USD",
          subtotal: 5000,
          adjustments: { discount: 0, tax: 0, taxBreakdown: { taxAmount: 0 }, shipping: 0 },
        },
      },
    ],
  });

  expect(report.segments).toMatchObject([
    {
      segmentId: "product-carafe",
      totalsByCurrency: [{ orders: 1, itemsSold: 2, couponCount: 0, grossSales: null }],
    },
    {
      segmentId: "product-mug",
      totalsByCurrency: [{ orders: 1, itemsSold: 1, couponCount: 0, grossSales: null }],
    },
  ]);
  expect(report.totalsByInterval[0]?.segments).toHaveLength(2);
});

it("segments discounted product lines with WooCommerce line tax and quantity-based shipping", () => {
  const report = buildRevenueReport({
    ...range,
    interval: "day",
    segmentBy: "product",
    orders: [
      {
        ...baseOrder,
        items: [
          { variantId: "variant-mug", productId: "product-mug", quantity: 1, unitAmount: 1000 },
          {
            variantId: "variant-carafe",
            productId: "product-carafe",
            quantity: 2,
            unitAmount: 2000,
          },
        ],
        pricingSnapshot: {
          currency: "USD",
          subtotal: 5000,
          adjustments: {
            discount: 300,
            tax: 500,
            shipping: 300,
            taxBreakdown: {
              taxAmount: 500,
              lines: [
                {
                  variantId: "variant-mug",
                  amount: 900,
                  netAmount: 900,
                  taxes: [{ rateId: "product-tax", amount: 90 }],
                  taxAmount: 90,
                  grossAmount: 990,
                },
                {
                  variantId: "variant-carafe",
                  amount: 3800,
                  netAmount: 3800,
                  taxes: [{ rateId: "product-tax", amount: 380 }],
                  taxAmount: 380,
                  grossAmount: 4180,
                },
              ],
              shipping: {
                amount: 300,
                netAmount: 300,
                taxes: [{ rateId: "shipping-tax", amount: 30 }],
                taxAmount: 30,
                grossAmount: 330,
              },
            },
          },
          coupon: {
            couponId: "coupon-1",
            code: "SAVE3",
            discount: 300,
            lineDiscounts: [
              { variantId: "variant-mug", amount: 100 },
              { variantId: "variant-carafe", amount: 200 },
            ],
          },
        },
      },
    ],
  });

  expect(report.segments).toMatchObject([
    {
      segmentId: "product-carafe",
      totalsByCurrency: [
        {
          orders: 1,
          itemsSold: 2,
          couponCount: 1,
          coupons: 300,
          netSales: 3800,
          taxes: 380,
          shipping: 200,
          totalSales: 4400,
        },
      ],
    },
    {
      segmentId: "product-mug",
      totalsByCurrency: [
        {
          orders: 1,
          itemsSold: 1,
          couponCount: 1,
          coupons: 300,
          netSales: 900,
          taxes: 90,
          shipping: 100,
          totalSales: 1100,
        },
      ],
    },
  ]);
});

it("matches WooCommerce product lookup row repetition for multiple coupons and product lines", () => {
  const report = buildRevenueReport({
    ...range,
    segmentBy: "product",
    orders: [
      {
        ...baseOrder,
        items: [
          { variantId: "variant-mug", productId: "product-mug", quantity: 1, unitAmount: 1000 },
          {
            variantId: "variant-cup",
            productId: "product-mug",
            quantity: 1,
            unitAmount: 2000,
          },
        ],
        pricingSnapshot: {
          currency: "USD",
          subtotal: 3000,
          adjustments: { discount: 300, tax: 0, taxBreakdown: { taxAmount: 0 }, shipping: 0 },
          coupons: [
            {
              couponId: "coupon-a",
              code: "SAVE1",
              discount: 100,
              lineDiscounts: [{ variantId: "variant-mug", amount: 100 }],
            },
            {
              couponId: "coupon-b",
              code: "SAVE2",
              discount: 200,
              lineDiscounts: [{ variantId: "variant-cup", amount: 200 }],
            },
          ],
        },
      },
    ],
  });

  expect(report.segments).toMatchObject([
    {
      segmentId: "product-mug",
      totalsByCurrency: [
        {
          orders: 1,
          itemsSold: 4,
          couponCount: 2,
          coupons: 600,
          grossSales: null,
          netSales: 5400,
          totalSales: 5400,
        },
      ],
    },
  ]);
});

it("fails closed for product segments when order-level adjustments have no product allocation", () => {
  expect(() =>
    buildRevenueReport({
      ...range,
      segmentBy: "product",
      orders: [
        {
          ...baseOrder,
          items: [
            { variantId: "variant-mug", productId: "product-mug", quantity: 1, unitAmount: 1000 },
          ],
          pricingSnapshot: {
            currency: "USD",
            subtotal: 1000,
            adjustments: { discount: 100, tax: 0, taxBreakdown: { taxAmount: 0 }, shipping: 0 },
            coupon: { code: "SAVE1", discount: 100 },
          },
        },
      ],
    }),
  ).toThrow("Revenue product segments require a saved line allocation");
});

it("fails closed when a saved order line has no historical product identity", () => {
  expect(() =>
    buildRevenueReport({
      ...range,
      segmentBy: "product",
      orders: [
        {
          ...baseOrder,
          items: [{ variantId: "variant-mug", quantity: 1, unitAmount: 1000 }],
          pricingSnapshot: {
            currency: "USD",
            subtotal: 1000,
            adjustments: { discount: 0, tax: 0, taxBreakdown: { taxAmount: 0 }, shipping: 0 },
          },
        },
      ],
    }),
  ).toThrow("Revenue product segments require saved product identity");
});

it("fails closed when product tax totals have no saved line allocation", () => {
  expect(() =>
    buildRevenueReport({
      ...range,
      segmentBy: "product",
      orders: [
        {
          ...baseOrder,
          items: [
            { variantId: "variant-mug", productId: "product-mug", quantity: 1, unitAmount: 1000 },
          ],
          pricingSnapshot: {
            currency: "USD",
            subtotal: 1000,
            adjustments: {
              discount: 0,
              tax: 900,
              taxBreakdown: {
                taxAmount: 900,
                lines: [],
                shipping: { amount: 0, taxAmount: 0 },
              },
              shipping: 0,
            },
          },
        },
      ],
    }),
  ).toThrow("Revenue product segments require saved product and shipping tax allocations");
});

it("segments item and shipping refunds by product on the refund event date", () => {
  const refundedAt = Date.parse("2026-12-20T12:00:00.000Z");
  const report = buildRevenueReport({
    startDate: "2026-12-19",
    endDate: "2026-12-20",
    timeZone: "UTC",
    segmentBy: "product",
    interval: "day",
    orders: [
      {
        ...baseOrder,
        placedAt: "2026-12-19T12:00:00.000Z",
        status: "partially_refunded",
        paymentStatus: "partially_refunded",
        refundedAmount: 165,
        items: [
          { variantId: "variant-mug", productId: "product-mug", quantity: 1, unitAmount: 1000 },
        ],
        pricingSnapshot: {
          currency: "USD",
          subtotal: 1000,
          adjustments: {
            discount: 0,
            tax: 65,
            shipping: 100,
            taxBreakdown: {
              taxAmount: 65,
              lines: [
                {
                  variantId: "variant-mug",
                  amount: 1000,
                  netAmount: 1000,
                  taxes: [{ rateId: "product-tax", amount: 60 }],
                  taxAmount: 60,
                  grossAmount: 1060,
                },
              ],
              shipping: { amount: 100, taxAmount: 5 },
            },
          },
        },
        refundLedger: {
          orderId: "order-1",
          entries: [
            {
              requestId: "00000000-0000-4000-8000-000000000001",
              digest: "a".repeat(64),
              actor: "staff-1",
              amount: 165,
              currency: "USD",
              method: "manual",
              components: {
                items: [
                  {
                    variantId: "variant-mug",
                    quantity: 1,
                    amount: 110,
                    taxAmount: 10,
                    taxes: [{ rateId: "product-tax", amount: 10 }],
                  },
                ],
                shipping: {
                  amount: 55,
                  taxAmount: 5,
                  taxes: [{ rateId: "shipping-tax", amount: 5 }],
                },
                fees: [],
              },
              externalReference: "refund-1",
              status: "recorded",
              createdAt: refundedAt,
              refundedAt,
            },
          ],
        },
      },
    ],
  });

  expect(report.segments).toMatchObject([
    {
      segmentId: "product-mug",
      totalsByCurrency: [
        {
          orders: 2,
          itemsSold: 0,
          returns: 165,
          netSales: 900,
          taxes: 50,
          shipping: 50,
          totalSales: 1000,
        },
      ],
    },
  ]);
  expect(report.totalsByInterval[0]?.segments).toMatchObject([
    {
      segmentId: "product-mug",
      totalsByCurrency: [
        {
          orders: 1,
          itemsSold: 1,
          returns: 0,
          netSales: 1000,
          taxes: 60,
          shipping: 100,
          totalSales: 1165,
        },
      ],
    },
  ]);
  expect(report.totalsByInterval[1]?.segments).toMatchObject([
    {
      segmentId: "product-mug",
      totalsByCurrency: [
        {
          orders: 1,
          itemsSold: -1,
          returns: 165,
          netSales: -100,
          taxes: -10,
          shipping: -50,
          totalSales: -165,
        },
      ],
    },
  ]);
});

it("segments multiple partial refunds on their separate event dates", () => {
  const firstRefundAt = Date.parse("2026-12-20T10:00:00.000Z");
  const secondRefundAt = Date.parse("2026-12-20T16:00:00.000Z");
  const report = buildRevenueReport({
    startDate: "2026-12-19",
    endDate: "2026-12-20",
    timeZone: "UTC",
    segmentBy: "product",
    interval: "day",
    orders: [
      {
        ...baseOrder,
        placedAt: "2026-12-19T12:00:00.000Z",
        status: "partially_refunded",
        paymentStatus: "partially_refunded",
        refundedAmount: 600,
        items: [
          { variantId: "variant-mug", productId: "product-mug", quantity: 2, unitAmount: 1000 },
        ],
        pricingSnapshot: {
          currency: "USD",
          subtotal: 2000,
          adjustments: { discount: 0, tax: 0, taxBreakdown: { taxAmount: 0 }, shipping: 100 },
        },
        refundLedger: {
          orderId: "order-1",
          entries: [
            {
              requestId: "00000000-0000-4000-8000-000000000005",
              digest: "e".repeat(64),
              actor: "staff-1",
              amount: 300,
              currency: "USD",
              method: "manual",
              components: {
                items: [
                  { variantId: "variant-mug", quantity: 1, amount: 250, taxAmount: 0, taxes: [] },
                ],
                shipping: { amount: 50, taxAmount: 0, taxes: [] },
                fees: [],
              },
              externalReference: "refund-part-1",
              status: "recorded",
              createdAt: firstRefundAt,
              refundedAt: firstRefundAt,
            },
            {
              requestId: "00000000-0000-4000-8000-000000000006",
              digest: "f".repeat(64),
              actor: "staff-1",
              amount: 300,
              currency: "USD",
              method: "manual",
              components: {
                items: [
                  { variantId: "variant-mug", quantity: 1, amount: 250, taxAmount: 0, taxes: [] },
                ],
                shipping: { amount: 50, taxAmount: 0, taxes: [] },
                fees: [],
              },
              externalReference: "refund-part-2",
              status: "recorded",
              createdAt: secondRefundAt,
              refundedAt: secondRefundAt,
            },
          ],
        },
      },
    ],
  });

  expect(report.segments).toMatchObject([
    {
      segmentId: "product-mug",
      totalsByCurrency: [
        { orders: 3, itemsSold: 0, returns: 600, netSales: 1500, shipping: 0, totalSales: 1500 },
      ],
    },
  ]);
  expect(report.totalsByInterval[1]?.segments).toMatchObject([
    {
      segmentId: "product-mug",
      totalsByCurrency: [
        {
          orders: 2,
          itemsSold: -2,
          returns: 600,
          netSales: -500,
          shipping: -100,
          totalSales: -600,
        },
      ],
    },
  ]);
});

it("allocates a multi-product refund shipping amount across refunded product quantities", () => {
  const refundedAt = Date.parse("2026-12-20T12:00:00.000Z");
  const report = buildRevenueReport({
    startDate: "2026-12-19",
    endDate: "2026-12-20",
    timeZone: "UTC",
    segmentBy: "product",
    interval: "day",
    orders: [
      {
        ...baseOrder,
        placedAt: "2026-12-19T12:00:00.000Z",
        status: "partially_refunded",
        paymentStatus: "partially_refunded",
        refundedAmount: 890,
        items: [
          { variantId: "variant-mug", productId: "product-mug", quantity: 2, unitAmount: 1000 },
          { variantId: "variant-cup", productId: "product-cup", quantity: 1, unitAmount: 2000 },
        ],
        pricingSnapshot: {
          currency: "USD",
          subtotal: 4000,
          adjustments: { discount: 0, tax: 0, taxBreakdown: { taxAmount: 0 }, shipping: 150 },
        },
        refundLedger: {
          orderId: "order-1",
          entries: [
            {
              requestId: "00000000-0000-4000-8000-000000000002",
              digest: "b".repeat(64),
              actor: "staff-1",
              amount: 890,
              currency: "USD",
              method: "manual",
              components: {
                items: [
                  { variantId: "variant-mug", quantity: 2, amount: 500, taxAmount: 0, taxes: [] },
                  { variantId: "variant-cup", quantity: 1, amount: 300, taxAmount: 0, taxes: [] },
                ],
                shipping: { amount: 90, taxAmount: 0, taxes: [] },
                fees: [],
              },
              externalReference: "refund-multi-product",
              status: "recorded",
              createdAt: refundedAt,
              refundedAt,
            },
          ],
        },
      },
    ],
  });

  expect(report.segments).toMatchObject([
    {
      segmentId: "product-cup",
      totalsByCurrency: [
        { orders: 2, itemsSold: 0, returns: 330, netSales: 1700, shipping: 20, totalSales: 1720 },
      ],
    },
    {
      segmentId: "product-mug",
      totalsByCurrency: [
        { orders: 2, itemsSold: 0, returns: 560, netSales: 1500, shipping: 40, totalSales: 1540 },
      ],
    },
  ]);
});

it("rejects product refund quantities that exceed a saved line across refund events", () => {
  const firstRefundAt = Date.parse("2026-12-19T12:00:00.000Z");
  const secondRefundAt = Date.parse("2026-12-20T12:00:00.000Z");

  expect(() =>
    buildRevenueReport({
      startDate: "2026-12-20",
      endDate: "2026-12-20",
      timeZone: "UTC",
      segmentBy: "product",
      orders: [
        {
          ...baseOrder,
          placedAt: "2026-12-18T12:00:00.000Z",
          status: "partially_refunded",
          paymentStatus: "partially_refunded",
          refundedAmount: 200,
          items: [
            { variantId: "variant-mug", productId: "product-mug", quantity: 1, unitAmount: 1000 },
          ],
          pricingSnapshot: {
            currency: "USD",
            subtotal: 1000,
            adjustments: { discount: 0, tax: 0, taxBreakdown: { taxAmount: 0 }, shipping: 0 },
          },
          refundLedger: {
            orderId: "order-1",
            entries: [
              {
                requestId: "00000000-0000-4000-8000-000000000003",
                digest: "c".repeat(64),
                actor: "staff-1",
                amount: 100,
                currency: "USD",
                method: "manual",
                components: {
                  items: [
                    { variantId: "variant-mug", quantity: 1, amount: 100, taxAmount: 0, taxes: [] },
                  ],
                  fees: [],
                },
                externalReference: "refund-first",
                status: "recorded",
                createdAt: firstRefundAt,
                refundedAt: firstRefundAt,
              },
              {
                requestId: "00000000-0000-4000-8000-000000000004",
                digest: "d".repeat(64),
                actor: "staff-1",
                amount: 100,
                currency: "USD",
                method: "manual",
                components: {
                  items: [
                    { variantId: "variant-mug", quantity: 1, amount: 100, taxAmount: 0, taxes: [] },
                  ],
                  fees: [],
                },
                externalReference: "refund-second",
                status: "recorded",
                createdAt: secondRefundAt,
                refundedAt: secondRefundAt,
              },
            ],
          },
        },
      ],
    }),
  ).toThrow("Revenue product refund quantity exceeds its saved order line");
});

it("omits shipping-only and fee-only refunds when WooCommerce has no product lookup rows", () => {
  const refundedAt = Date.parse("2026-12-20T12:00:00.000Z");
  const report = buildRevenueReport({
    startDate: "2026-12-20",
    endDate: "2026-12-20",
    timeZone: "UTC",
    segmentBy: "product",
    orders: [
      {
        ...baseOrder,
        placedAt: "2026-12-19T12:00:00.000Z",
        status: "partially_refunded",
        paymentStatus: "partially_refunded",
        refundedAmount: 100,
        items: [
          { variantId: "variant-mug", productId: "product-mug", quantity: 1, unitAmount: 1000 },
        ],
        pricingSnapshot: {
          currency: "USD",
          subtotal: 1000,
          adjustments: { discount: 0, tax: 0, taxBreakdown: { taxAmount: 0 }, shipping: 0 },
        },
        refundLedger: {
          orderId: "order-1",
          entries: [
            {
              requestId: "00000000-0000-4000-8000-000000000001",
              digest: "a".repeat(64),
              actor: "staff-1",
              amount: 50,
              currency: "USD",
              method: "manual",
              components: {
                items: [],
                shipping: { amount: 50, taxAmount: 0, taxes: [] },
                fees: [],
              },
              externalReference: "refund-1",
              status: "recorded",
              createdAt: refundedAt,
              refundedAt,
            },
            {
              requestId: "00000000-0000-4000-8000-000000000007",
              digest: "1".repeat(64),
              actor: "staff-1",
              amount: 50,
              currency: "USD",
              method: "manual",
              components: {
                items: [],
                fees: [{ id: "fee-1", amount: 50, taxAmount: 0, taxes: [] }],
              },
              externalReference: "refund-fee-only",
              status: "recorded",
              createdAt: refundedAt + 1,
              refundedAt: refundedAt + 1,
            },
          ],
        },
      },
    ],
  });

  expect(report.segments).toEqual([]);
});

it("matches WooCommerce's 11.4.2 coupon-join repetition for one order with two coupons", () => {
  const report = buildRevenueReport({
    ...range,
    segmentBy: "coupon",
    orders: [
      {
        ...baseOrder,
        items: [{ quantity: 1 }],
        pricingSnapshot: {
          currency: "USD",
          subtotal: 10_000,
          adjustments: { discount: 1500, tax: 0, taxBreakdown: { taxAmount: 0 }, shipping: 0 },
          coupons: [
            { code: "SAVE10", discount: 1000 },
            { code: "SAVE5", discount: 500 },
          ],
        },
      },
    ],
  });

  expect(report.segments).toMatchObject([
    {
      segmentId: "SAVE10",
      totalsByCurrency: [
        {
          orders: 2,
          itemsSold: 2,
          couponCount: 2,
          coupons: 2000,
          netSales: 17_000,
          totalSales: 17_000,
        },
      ],
    },
    {
      segmentId: "SAVE5",
      totalsByCurrency: [
        {
          orders: 2,
          itemsSold: 2,
          couponCount: 2,
          coupons: 1000,
          netSales: 17_000,
          totalSales: 17_000,
        },
      ],
    },
  ]);
});

it("preserves fractional WooCommerce shipping shares until coupon-join aggregation", () => {
  const report = buildRevenueReport({
    ...range,
    segmentBy: "product",
    orders: [
      {
        ...baseOrder,
        items: [
          {
            variantId: "variant-first",
            productId: "product-shared",
            quantity: 1,
            unitAmount: 5000,
          },
          {
            variantId: "variant-second",
            productId: "product-shared",
            quantity: 1,
            unitAmount: 5000,
          },
        ],
        pricingSnapshot: {
          currency: "USD",
          subtotal: 10_000,
          adjustments: { discount: 1500, tax: 0, taxBreakdown: { taxAmount: 0 }, shipping: 1 },
          coupons: [
            {
              couponId: "coupon-a",
              code: "SAVE10",
              discount: 1000,
              lineDiscounts: [
                { variantId: "variant-first", amount: 500 },
                { variantId: "variant-second", amount: 500 },
              ],
            },
            {
              couponId: "coupon-b",
              code: "SAVE5",
              discount: 500,
              lineDiscounts: [
                { variantId: "variant-first", amount: 250 },
                { variantId: "variant-second", amount: 250 },
              ],
            },
          ],
        },
      },
    ],
  });

  expect(report.segments).toMatchObject([
    {
      segmentId: "product-shared",
      totalsByCurrency: [
        {
          orders: 1,
          itemsSold: 4,
          couponCount: 2,
          coupons: 3000,
          netSales: 17_000,
          shipping: 2,
          totalSales: 17_002,
        },
      ],
    },
  ]);
});

it("keeps recreated coupon records with the same code in separate historical segments", () => {
  const report = buildRevenueReport({
    ...range,
    segmentBy: "coupon",
    orders: [
      {
        ...baseOrder,
        orderId: "order-old-coupon",
        pricingSnapshot: {
          currency: "USD",
          subtotal: 10_000,
          adjustments: { discount: 1000, tax: 0, taxBreakdown: { taxAmount: 0 }, shipping: 0 },
          coupons: [{ couponId: "coupon-old", code: "SAME-CODE", discount: 1000 }],
        },
        refundLedger: { orderId: "order-old-coupon", entries: [] },
      },
      {
        ...baseOrder,
        orderId: "order-new-coupon",
        pricingSnapshot: {
          currency: "USD",
          subtotal: 20_000,
          adjustments: { discount: 2000, tax: 0, taxBreakdown: { taxAmount: 0 }, shipping: 0 },
          coupons: [{ couponId: "coupon-new", code: "SAME-CODE", discount: 2000 }],
        },
        refundLedger: { orderId: "order-new-coupon", entries: [] },
      },
    ],
  });

  expect(report.totalsByCurrency).toMatchObject([{ currency: "USD", couponCount: 2 }]);
  expect(report.segments).toMatchObject([
    { segmentId: "coupon-new", segmentLabel: "SAME-CODE" },
    { segmentId: "coupon-old", segmentLabel: "SAME-CODE" },
  ]);
});

it("fails coupon segmentation closed when an applied coupon has no saved identity", () => {
  expect(() =>
    buildRevenueReport({
      ...range,
      segmentBy: "coupon",
      orders: [
        {
          ...baseOrder,
          pricingSnapshot: {
            ...baseOrder.pricingSnapshot,
            coupon: { discount: 1000 },
          },
        },
      ],
    }),
  ).toThrow("Revenue coupon segments require an identity for every applied coupon.");
});

it("fails coupon segmentation closed for an unattributed refund on an older coupon order", () => {
  const refundAt = Date.parse("2026-12-20T12:00:00.000Z");
  expect(() =>
    buildRevenueReport({
      ...range,
      segmentBy: "coupon",
      orders: [
        {
          ...baseOrder,
          placedAt: "2026-12-01T12:00:00.000Z",
          refundedAmount: 100,
          pricingSnapshot: {
            ...baseOrder.pricingSnapshot,
            coupon: { discount: 1000 },
          },
          refundLedger: {
            orderId: baseOrder.orderId,
            entries: [
              {
                requestId: "d7800243-866d-4fca-a9a0-aa6af70bb6b2",
                digest: "a".repeat(64),
                actor: "staff",
                amount: 100,
                currency: "USD",
                method: "manual",
                components: {
                  items: [
                    {
                      variantId: "variant-1",
                      quantity: 1,
                      amount: 100,
                      taxAmount: 0,
                      taxes: [],
                    },
                  ],
                  fees: [],
                },
                externalReference: "refund-100",
                status: "recorded",
                createdAt: refundAt,
                refundedAt: refundAt,
              },
            ],
          },
        },
      ],
    }),
  ).toThrow("Revenue coupon segments require an identity for every applied coupon.");
});

it("returns daily per-currency rows using store-local order placement dates", () => {
  const report = buildRevenueReport({
    startDate: "2026-12-19",
    endDate: "2026-12-21",
    timeZone: "America/Los_Angeles",
    orders: [
      { ...baseOrder, placedAt: "2026-12-20T07:30:00.000Z" },
      {
        ...baseOrder,
        orderId: "order-2",
        placedAt: "2026-12-20T20:30:00.000Z",
        pricingSnapshot: {
          currency: "USD",
          subtotal: 3000,
          adjustments: { discount: 0, tax: 0, taxBreakdown: { taxAmount: 0 }, shipping: 0 },
        },
        refundLedger: { orderId: "order-2", entries: [] },
      },
      {
        ...baseOrder,
        orderId: "order-3",
        placedAt: "2026-12-21T07:30:00.000Z",
        refundLedger: { orderId: "order-3", entries: [] },
      },
    ],
  });

  expect(report.dailyTotalsByDate).toMatchObject([
    { date: "2026-12-19", totalsByCurrency: [{ currency: "USD", orders: 1, grossSales: 10_000 }] },
    { date: "2026-12-20", totalsByCurrency: [{ currency: "USD", orders: 2, grossSales: 13_000 }] },
  ]);
  expect(report.totalsByCurrency).toMatchObject([
    { currency: "USD", orders: 3, itemsSold: 6, couponCount: 1, grossSales: 23_000 },
  ]);
  expect(report.hourlyTotalsBySlot).toEqual([]);
});

it("keeps offset-specific hour slots and also aggregates WooCommerce local-hour revenue", () => {
  const fallBack = buildRevenueReport({
    startDate: "2026-11-01",
    endDate: "2026-11-01",
    timeZone: "America/Los_Angeles",
    interval: "day",
    orders: [
      { ...baseOrder, placedAt: "2026-11-01T08:15:00.000Z" },
      {
        ...baseOrder,
        orderId: "order-2",
        placedAt: "2026-11-01T09:15:00.000Z",
        refundLedger: { orderId: "order-2", entries: [] },
      },
    ],
  });
  expect(fallBack.hourlyTotalsBySlot).toHaveLength(25);
  expect(
    fallBack.hourlyTotalsBySlot
      .filter((slot) => slot.hour === "01:00")
      .map((slot) => [slot.utcOffset, slot.totalsByCurrency[0]?.orders]),
  ).toEqual([
    ["-07:00", 1],
    ["-08:00", 1],
  ]);
  expect(fallBack.hourlyTotalsByHour).toHaveLength(24);
  expect(fallBack.hourlyTotalsByHour.find(({ hour }) => hour === "01:00")).toMatchObject({
    totalsByCurrency: [{ orders: 2, couponCount: 1, grossSales: 20_000 }],
  });

  const springForward = buildRevenueReport({
    startDate: "2026-03-08",
    endDate: "2026-03-08",
    timeZone: "America/Los_Angeles",
    interval: "day",
    orders: [],
  });
  expect(springForward.hourlyTotalsBySlot).toHaveLength(23);
  expect(springForward.hourlyTotalsBySlot.some((slot) => slot.hour === "02:00")).toBe(false);
  expect(springForward.hourlyTotalsByHour).toHaveLength(23);
  expect(springForward.hourlyTotalsByHour.some((slot) => slot.hour === "02:00")).toBe(false);
});

it("merges repeated local hours across a thirty-minute daylight-saving transition", () => {
  const fallBack = buildRevenueReport({
    startDate: "2026-04-05",
    endDate: "2026-04-05",
    timeZone: "Australia/Lord_Howe",
    interval: "day",
    orders: [
      { ...baseOrder, placedAt: "2026-04-04T14:50:00.000Z" },
      {
        ...baseOrder,
        orderId: "order-2",
        placedAt: "2026-04-04T15:15:00.000Z",
        refundLedger: { orderId: "order-2", entries: [] },
      },
    ],
  });

  expect(fallBack.hourlyTotalsByHour.find(({ hour }) => hour === "01:00")).toMatchObject({
    totalsByCurrency: [{ orders: 2, grossSales: 20_000 }],
  });
});

it("groups paid-date revenue by the recorded payment date and falls back for legacy paid orders", () => {
  const report = buildRevenueReport({
    startDate: "2026-12-21",
    endDate: "2026-12-21",
    timeZone: "UTC",
    dateType: "paid",
    interval: "day",
    orders: [
      {
        ...baseOrder,
        placedAt: "2026-12-20T23:00:00.000Z",
        paidAt: "2026-12-21T01:00:00.000Z",
      },
      {
        ...baseOrder,
        orderId: "legacy-paid",
        placedAt: "2026-12-21T02:00:00.000Z",
        refundLedger: { orderId: "legacy-paid", entries: [] },
      },
      {
        ...baseOrder,
        orderId: "not-paid",
        paymentStatus: "unpaid",
        placedAt: "2026-12-21T03:00:00.000Z",
        refundLedger: { orderId: "not-paid", entries: [] },
      },
    ],
  });
  expect(report).toMatchObject({
    dateBasis: "payment_recorded",
    totalsByCurrency: [{ currency: "USD", orders: 2 }],
    totalsByInterval: [{ intervalStart: "2026-12-21", totalsByCurrency: [{ orders: 2 }] }],
  });
});

it("groups completed-date revenue only when the order has a recorded completion timestamp", () => {
  const report = buildRevenueReport({
    startDate: "2026-12-22",
    endDate: "2026-12-22",
    timeZone: "UTC",
    dateType: "completed",
    interval: "day",
    orders: [
      {
        ...baseOrder,
        orderId: "completed-order",
        placedAt: "2026-12-20T12:00:00.000Z",
        completedAt: "2026-12-22T12:00:00.000Z",
        refundLedger: { orderId: "completed-order", entries: [] },
      },
      {
        ...baseOrder,
        orderId: "not-completed",
        refundLedger: { orderId: "not-completed", entries: [] },
      },
    ],
  });
  expect(report).toMatchObject({
    dateBasis: "completion_recorded",
    totalsByCurrency: [{ currency: "USD", orders: 1 }],
    totalsByInterval: [{ intervalStart: "2026-12-22", totalsByCurrency: [{ orders: 1 }] }],
  });
});

it("groups revenue intervals with the configured store week start and calendar boundaries", () => {
  const orders = [
    { ...baseOrder, placedAt: "2026-12-19T12:00:00.000Z" },
    {
      ...baseOrder,
      orderId: "sunday",
      placedAt: "2026-12-20T12:00:00.000Z",
      refundLedger: { orderId: "sunday", entries: [] },
    },
    {
      ...baseOrder,
      orderId: "monday",
      placedAt: "2026-12-21T12:00:00.000Z",
      refundLedger: { orderId: "monday", entries: [] },
    },
  ];
  const mondayWeek = buildRevenueReport({
    startDate: "2026-12-19",
    endDate: "2026-12-21",
    timeZone: "UTC",
    interval: "week",
    weekStartsOn: 1,
    orders,
  });
  expect(mondayWeek.totalsByInterval).toMatchObject([
    { intervalStart: "2026-12-14", totalsByCurrency: [{ orders: 2 }] },
    { intervalStart: "2026-12-21", totalsByCurrency: [{ orders: 1 }] },
  ]);

  const sundayWeek = buildRevenueReport({
    startDate: "2026-12-19",
    endDate: "2026-12-21",
    timeZone: "UTC",
    interval: "week",
    weekStartsOn: 0,
    orders,
  });
  expect(sundayWeek.totalsByInterval).toMatchObject([
    { intervalStart: "2026-12-13", totalsByCurrency: [{ orders: 1 }] },
    { intervalStart: "2026-12-20", totalsByCurrency: [{ orders: 2 }] },
  ]);

  const periodOrders = [
    { ...baseOrder, placedAt: "2026-12-31T12:00:00.000Z" },
    {
      ...baseOrder,
      orderId: "next-year",
      placedAt: "2027-01-01T12:00:00.000Z",
      refundLedger: { orderId: "next-year", entries: [] },
    },
  ];
  expect(
    buildRevenueReport({
      startDate: "2026-12-31",
      endDate: "2027-01-01",
      timeZone: "UTC",
      interval: "month",
      orders: periodOrders,
    }).totalsByInterval,
  ).toMatchObject([
    { intervalStart: "2026-12-01", totalsByCurrency: [{ orders: 1 }] },
    { intervalStart: "2027-01-01", totalsByCurrency: [{ orders: 1 }] },
  ]);
  expect(
    buildRevenueReport({
      startDate: "2026-12-31",
      endDate: "2027-01-01",
      timeZone: "UTC",
      interval: "quarter",
      orders: periodOrders,
    }).totalsByInterval,
  ).toMatchObject([
    { intervalStart: "2026-10-01", totalsByCurrency: [{ orders: 1 }] },
    { intervalStart: "2027-01-01", totalsByCurrency: [{ orders: 1 }] },
  ]);
  expect(
    buildRevenueReport({
      startDate: "2026-12-31",
      endDate: "2027-01-01",
      timeZone: "UTC",
      interval: "year",
      orders: periodOrders,
    }).totalsByInterval,
  ).toMatchObject([
    { intervalStart: "2026-01-01", totalsByCurrency: [{ orders: 1 }] },
    { intervalStart: "2027-01-01", totalsByCurrency: [{ orders: 1 }] },
  ]);
});

it("returns every selected interval and zero totals for periods without orders", () => {
  const report = buildRevenueReport({
    startDate: "2026-12-18",
    endDate: "2026-12-22",
    timeZone: "UTC",
    interval: "day",
    orders: [
      { ...baseOrder, placedAt: "2026-12-18T12:00:00.000Z" },
      {
        ...baseOrder,
        orderId: "last-day",
        placedAt: "2026-12-22T12:00:00.000Z",
        refundLedger: { orderId: "last-day", entries: [] },
      },
    ],
  });

  expect(report.totalsByInterval).toMatchObject([
    { intervalStart: "2026-12-18", totalsByCurrency: [{ currency: "USD", orders: 1 }] },
    {
      intervalStart: "2026-12-19",
      complete: true,
      totalsByCurrency: [{ currency: "USD", orders: 0, grossSales: 0, totalSales: 0 }],
    },
    {
      intervalStart: "2026-12-20",
      complete: true,
      totalsByCurrency: [{ currency: "USD", orders: 0, grossSales: 0, totalSales: 0 }],
    },
    {
      intervalStart: "2026-12-21",
      complete: true,
      totalsByCurrency: [{ currency: "USD", orders: 0, grossSales: 0, totalSales: 0 }],
    },
    { intervalStart: "2026-12-22", totalsByCurrency: [{ currency: "USD", orders: 1 }] },
  ]);

  const emptyRange = buildRevenueReport({
    startDate: "2026-12-18",
    endDate: "2026-12-20",
    timeZone: "UTC",
    interval: "day",
    orders: [],
  });
  expect(emptyRange.totalsByInterval).toEqual([
    { intervalStart: "2026-12-18", complete: true, totalsByCurrency: [] },
    { intervalStart: "2026-12-19", complete: true, totalsByCurrency: [] },
    { intervalStart: "2026-12-20", complete: true, totalsByCurrency: [] },
  ]);
});

it("subtracts recorded item, shipping, and tax refunds on the refund event date", () => {
  const refunded = {
    ...baseOrder,
    status: "partially_refunded",
    paymentStatus: "partially_refunded",
    refundedAmount: 1320,
    refundLedger: {
      orderId: "order-1",
      entries: [
        {
          requestId: "f01cbf0a-418b-42e2-99f2-e20432cfd403",
          digest: "a".repeat(64),
          actor: "staff",
          amount: 1320,
          currency: "USD",
          status: "recorded",
          externalReference: "refund-1",
          createdAt: 1_797_769_200_000,
          refundedAt: Date.parse("2026-12-20T15:00:00.000Z"),
          components: {
            items: [
              {
                variantId: "blue",
                quantity: 1,
                amount: 1090,
                taxAmount: 90,
                taxes: [{ rateId: "standard", amount: 90 }],
              },
            ],
            shipping: {
              amount: 230,
              taxAmount: 30,
              taxes: [{ rateId: "standard", amount: 30 }],
            },
            fees: [],
          },
        },
      ],
    },
  };
  expect(buildRevenueReport({ ...range, orders: [refunded] }).totalsByCurrency).toMatchObject([
    {
      currency: "USD",
      returns: 1320,
      taxes: 780,
      shipping: 1800,
      netSales: 8000,
      totalSales: 10_580,
    },
  ]);
});

it("includes a prior order's refund in its own date interval without recounting the sale", () => {
  const priorRefund = {
    ...baseOrder,
    orderId: "prior-refund-order",
    placedAt: "2026-12-19T10:00:00.000Z",
    status: "partially_refunded",
    paymentStatus: "partially_refunded",
    refundedAmount: 1320,
    refundLedger: {
      orderId: "prior-refund-order",
      entries: [
        {
          requestId: "f01cbf0a-418b-42e2-99f2-e20432cfd403",
          digest: "a".repeat(64),
          actor: "staff",
          amount: 1320,
          currency: "USD",
          status: "recorded",
          externalReference: "refund-1",
          createdAt: 1_797_769_200_000,
          refundedAt: Date.parse("2026-12-20T15:00:00.000Z"),
          components: {
            items: [
              {
                variantId: "blue",
                quantity: 1,
                amount: 1090,
                taxAmount: 90,
                taxes: [{ rateId: "standard", amount: 90 }],
              },
            ],
            shipping: {
              amount: 230,
              taxAmount: 30,
              taxes: [{ rateId: "standard", amount: 30 }],
            },
            fees: [],
          },
        },
      ],
    },
  };
  const report = buildRevenueReport({
    startDate: "2026-12-19",
    endDate: "2026-12-20",
    timeZone: "UTC",
    interval: "day",
    orders: [priorRefund],
  });
  expect(report.totalsByInterval).toMatchObject([
    {
      intervalStart: "2026-12-19",
      totalsByCurrency: [
        { currency: "USD", orders: 1, itemsSold: 2, grossSales: 10_000, returns: 0 },
      ],
    },
    {
      intervalStart: "2026-12-20",
      totalsByCurrency: [
        {
          currency: "USD",
          orders: 0,
          itemsSold: -1,
          grossSales: 0,
          returns: 1320,
          coupons: 0,
          netSales: -1000,
          taxes: -120,
          shipping: -200,
          totalSales: -1320,
        },
      ],
    },
  ]);
  expect(report.totalsByCurrency).toMatchObject([{ currency: "USD", itemsSold: 1 }]);
});

it("leaves net items sold unavailable when a dated refund has no item quantity evidence", () => {
  const amountOnlyRefund = {
    ...baseOrder,
    orderId: "amount-only-refund",
    placedAt: "2026-12-19T10:00:00.000Z",
    status: "partially_refunded",
    paymentStatus: "partially_refunded",
    refundedAmount: 500,
    refundLedger: {
      orderId: "amount-only-refund",
      entries: [
        {
          requestId: "e1111111-1111-4111-8111-111111111111",
          digest: "f".repeat(64),
          actor: "staff",
          amount: 500,
          currency: "USD",
          status: "recorded",
          externalReference: "amount-only-refund-1",
          createdAt: Date.parse("2026-12-20T15:00:00.000Z"),
          refundedAt: Date.parse("2026-12-20T15:00:00.000Z"),
        },
      ],
    },
  };

  const report = buildRevenueReport({
    startDate: "2026-12-20",
    endDate: "2026-12-20",
    timeZone: "UTC",
    interval: "day",
    orders: [amountOnlyRefund],
  });

  expect(report.totalsByCurrency).toMatchObject([
    { currency: "USD", ordersMissingItemQuantity: 1, itemsSold: null },
  ]);
});

it("includes a saved coupon discount in the net refunded item amount and separates its tax", () => {
  const discountedRefund = {
    ...baseOrder,
    orderId: "discounted-refund-order",
    placedAt: "2026-12-19T10:00:00.000Z",
    status: "partially_refunded",
    paymentStatus: "partially_refunded",
    refundedAmount: 1035,
    pricingSnapshot: {
      currency: "USD",
      subtotal: 3000,
      adjustments: {
        discount: 300,
        tax: 405,
        taxBreakdown: { taxAmount: 405 },
        shipping: 0,
      },
      coupon: { code: "SAVE10", discount: 300 },
    },
    refundLedger: {
      orderId: "discounted-refund-order",
      entries: [
        {
          requestId: "d1111111-1111-4111-8111-111111111111",
          digest: "e".repeat(64),
          actor: "staff",
          amount: 1035,
          currency: "USD",
          status: "recorded",
          externalReference: "discounted-refund-1",
          createdAt: Date.parse("2026-12-20T15:00:00.000Z"),
          refundedAt: Date.parse("2026-12-20T15:00:00.000Z"),
          components: {
            items: [
              {
                variantId: "blue",
                quantity: 1,
                amount: 1035,
                taxAmount: 135,
                taxes: [
                  { rateId: "standard", amount: 90 },
                  { rateId: "reduced", amount: 45 },
                ],
              },
            ],
            fees: [],
          },
        },
      ],
    },
  };

  expect(
    buildRevenueReport({ ...range, orders: [discountedRefund] }).totalsByCurrency,
  ).toMatchObject([
    {
      currency: "USD",
      orders: 0,
      returns: 1035,
      coupons: 0,
      netSales: -900,
      taxes: -135,
      shipping: 0,
      totalSales: -1035,
    },
  ]);
});

it("keeps gross Returns and net sales reconciled for a fully refunded taxable order", () => {
  const fullyRefunded = {
    ...baseOrder,
    orderId: "fully-refunded-taxable-order",
    placedAt: "2026-12-19T10:00:00.000Z",
    status: "refunded",
    paymentStatus: "refunded",
    refundedAmount: 3450,
    items: [{ quantity: 1 }],
    pricingSnapshot: {
      currency: "USD",
      subtotal: 3000,
      adjustments: { discount: 0, tax: 450, taxBreakdown: { taxAmount: 450 }, shipping: 0 },
    },
    refundLedger: {
      orderId: "fully-refunded-taxable-order",
      entries: [
        {
          requestId: "71a69ad6-7c32-4bf2-bfd4-069db341b29b",
          digest: "b".repeat(64),
          actor: "staff",
          amount: 3450,
          currency: "USD",
          status: "recorded",
          externalReference: "full-tax-refund",
          createdAt: Date.parse("2026-12-20T15:00:00.000Z"),
          refundedAt: Date.parse("2026-12-20T15:00:00.000Z"),
          components: {
            items: [
              {
                variantId: "taxed-product",
                quantity: 1,
                amount: 3450,
                taxAmount: 450,
                taxes: [{ rateId: "standard", amount: 450 }],
              },
            ],
            fees: [],
          },
        },
      ],
    },
  };

  const report = buildRevenueReport({
    startDate: "2026-12-19",
    endDate: "2026-12-20",
    timeZone: "UTC",
    interval: "day",
    orders: [fullyRefunded],
  });

  expect(report.totalsByCurrency).toMatchObject([
    {
      currency: "USD",
      orders: 1,
      grossSales: 3000,
      returns: 3450,
      netSales: 0,
      taxes: 0,
      totalSales: 0,
    },
  ]);
  expect(report.totalsByInterval[1]?.totalsByCurrency).toMatchObject([
    {
      currency: "USD",
      orders: 0,
      grossSales: 0,
      returns: 3450,
      netSales: -3000,
      taxes: -450,
      totalSales: -3450,
    },
  ]);
});

it("leaves totals unavailable for missing snapshots and unallocated refunds", () => {
  const report = buildRevenueReport({
    ...range,
    orders: [
      {
        ...baseOrder,
        orderId: "missing",
        pricingSnapshot: undefined,
        refundLedger: { orderId: "missing", entries: [] },
      },
      {
        ...baseOrder,
        orderId: "fees",
        refundLedger: { orderId: "fees", entries: [] },
        pricingSnapshot: {
          ...baseOrder.pricingSnapshot,
          adjustments: {
            ...baseOrder.pricingSnapshot.adjustments,
            fees: [{ amount: 500, taxAmount: 50 }],
          },
        },
      },
      {
        ...baseOrder,
        orderId: "unallocated",
        refundedAmount: 100,
        refundLedger: { orderId: "unallocated", entries: [] },
      },
    ],
  });
  expect(report.complete).toBe(false);
  expect(report.totalsByCurrency).toMatchObject([
    {
      currency: "USD",
      complete: false,
      orders: 3,
      ordersMissingSnapshot: 1,
      ordersMissingRefundAllocation: 1,
      ordersWithUnsupportedFees: 0,
      grossSales: null,
      totalSales: null,
    },
  ]);
});

it("keeps unavailable item and coupon counts explicit when source facts are missing", () => {
  const report = buildRevenueReport({
    ...range,
    orders: [
      {
        ...baseOrder,
        orderId: "missing-items",
        items: undefined,
        refundLedger: { orderId: "missing-items", entries: [] },
      },
      {
        ...baseOrder,
        orderId: "missing-coupon-snapshot",
        pricingSnapshot: undefined,
        refundLedger: { orderId: "missing-coupon-snapshot", entries: [] },
      },
    ],
  });

  expect(report.totalsByCurrency).toMatchObject([
    {
      currency: "USD",
      ordersMissingItemQuantity: 1,
      itemsSold: null,
      couponCount: null,
    },
  ]);
});

it("counts unique coupon codes across orders and leaves legacy identity unknown", () => {
  const report = buildRevenueReport({
    ...range,
    orders: [
      baseOrder,
      {
        ...baseOrder,
        orderId: "same-coupon-other-case",
        pricingSnapshot: {
          ...baseOrder.pricingSnapshot,
          coupon: { code: "save10", discount: 1000 },
        },
        refundLedger: { orderId: "same-coupon-other-case", entries: [] },
      },
      {
        ...baseOrder,
        orderId: "legacy-coupon",
        pricingSnapshot: {
          ...baseOrder.pricingSnapshot,
          coupon: { discount: 1000 },
        },
        refundLedger: { orderId: "legacy-coupon", entries: [] },
      },
    ],
  });

  expect(report.totalsByCurrency).toMatchObject([
    {
      currency: "USD",
      couponCount: null,
      ordersMissingCouponIdentity: 1,
    },
  ]);
  const knownIdentityReport = buildRevenueReport({
    ...range,
    orders: [
      baseOrder,
      {
        ...baseOrder,
        orderId: "same-coupon-other-case",
        pricingSnapshot: {
          ...baseOrder.pricingSnapshot,
          coupon: { code: "save10", discount: 1000 },
        },
        refundLedger: { orderId: "same-coupon-other-case", entries: [] },
      },
    ],
  });
  expect(knownIdentityReport.totalsByCurrency).toMatchObject([{ couponCount: 1 }]);
});

it("rejects duplicate orders, mismatched currencies, and invalid ranges", () => {
  expect(() => buildRevenueReport({ ...range, orders: [baseOrder, baseOrder] })).toThrow(
    "duplicate order",
  );
  expect(() =>
    buildRevenueReport({
      ...range,
      orders: [
        { ...baseOrder, pricingSnapshot: { ...baseOrder.pricingSnapshot, currency: "EUR" } },
      ],
    }),
  ).toThrow("currency does not match");
  expect(() =>
    buildRevenueReport({ ...range, startDate: "2026-12-21", endDate: "2026-12-20", orders: [] }),
  ).toThrow("date range is invalid");
});
