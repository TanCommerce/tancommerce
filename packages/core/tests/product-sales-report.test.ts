import { expect, it } from "vite-plus/test";
import {
  buildFilteredProductSalesDailyTotals,
  buildFilteredProductSalesDailyTotalsByProduct,
  buildFilteredProductSalesHourlyTotals,
  buildFilteredProductSalesHourlyTotalsByProduct,
  buildFilteredProductSalesHourlyTotalsByVariant,
  buildProductSalesDailyTotals,
  buildProductSalesHourlyTotals,
  buildProductSalesReport,
} from "../src/product-sales-report.ts";

const includeProductA = (_variantId: string, productId: string | null) => productId === "product-a";
const includeSelectedProducts = (productId: string) =>
  productId === "product-a" || productId === "product-b";
const includeProductAById = (productId: string) => productId === "product-a";

it("keeps repeated store-local hours distinct in variable-product variation charts", () => {
  const hourly = buildFilteredProductSalesHourlyTotalsByVariant({
    orders: [
      {
        orderId: "variation-chart-fall-first",
        placedAt: "2026-11-01T05:30:00.000Z",
        status: "processing",
        paymentStatus: "paid",
        currency: "USD",
        refundedAmount: 0,
        items: [{ variantId: "blue", quantity: 1, unitAmount: 2500 }],
        pricingSnapshot: { currency: "USD" },
        refundLedger: { orderId: "variation-chart-fall-first", entries: [] },
      },
      {
        orderId: "variation-chart-fall-second",
        placedAt: "2026-11-01T06:30:00.000Z",
        status: "processing",
        paymentStatus: "paid",
        currency: "USD",
        refundedAmount: 0,
        items: [{ variantId: "blue", quantity: 2, unitAmount: 2500 }],
        pricingSnapshot: { currency: "USD" },
        refundLedger: { orderId: "variation-chart-fall-second", entries: [] },
      },
    ],
    date: "2026-11-01",
    timeZone: "America/New_York",
    productId: "product-a",
    productByVariant: new Map([["blue", "product-a"]]),
    includeVariant: () => true,
  });

  expect(hourly).toHaveLength(25);
  expect(
    hourly
      .filter(({ hour }) => hour === "01:00")
      .map(({ utcOffset, totalsByVariantCurrency }) => ({ utcOffset, totalsByVariantCurrency })),
  ).toEqual([
    {
      utcOffset: "-04:00",
      totalsByVariantCurrency: [
        { variantId: "blue", currency: "USD", itemsSold: 1, netSales: 2500, orders: 1 },
      ],
    },
    {
      utcOffset: "-05:00",
      totalsByVariantCurrency: [
        { variantId: "blue", currency: "USD", itemsSold: 2, netSales: 5000, orders: 1 },
      ],
    },
  ]);
});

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

it("builds filtered product chart totals without counting multi-product orders twice", () => {
  const orders = [
    {
      orderId: "filtered-order-one",
      placedAt: "2026-12-20T10:15:00.000Z",
      status: "processing",
      paymentStatus: "paid",
      currency: "USD",
      refundedAmount: 0,
      items: [
        { variantId: "a-blue", quantity: 2, unitAmount: 1000 },
        { variantId: "b-red", quantity: 1, unitAmount: 5000 },
      ],
      pricingSnapshot: { currency: "USD" },
      refundLedger: { orderId: "filtered-order-one", entries: [] },
    },
    {
      orderId: "filtered-order-two",
      placedAt: "2026-12-20T11:15:00.000Z",
      status: "paid",
      paymentStatus: "paid",
      currency: "USD",
      refundedAmount: 0,
      items: [
        { variantId: "a-green", quantity: 1, unitAmount: 1500 },
        { variantId: "b-blue", quantity: 3, unitAmount: 800 },
      ],
      pricingSnapshot: { currency: "USD" },
      refundLedger: { orderId: "filtered-order-two", entries: [] },
    },
  ];
  const productByVariant = new Map([
    ["a-blue", "product-a"],
    ["a-green", "product-a"],
    ["b-red", "product-b"],
    ["b-blue", "product-b"],
  ]);
  expect(
    buildFilteredProductSalesDailyTotals({
      orders,
      startDate: "2026-12-20",
      endDate: "2026-12-20",
      timeZone: "UTC",
      productByVariant,
      includeVariant: includeProductA,
    }),
  ).toEqual([{ date: "2026-12-20", currency: "USD", itemsSold: 3, netSales: 3500, orders: 2 }]);

  expect(
    buildFilteredProductSalesDailyTotalsByProduct({
      orders,
      startDate: "2026-12-20",
      endDate: "2026-12-20",
      timeZone: "UTC",
      productByVariant,
      includeProduct: includeSelectedProducts,
    }),
  ).toEqual([
    {
      date: "2026-12-20",
      productId: "product-a",
      currency: "USD",
      itemsSold: 3,
      netSales: 3500,
      orders: 2,
    },
    {
      date: "2026-12-20",
      productId: "product-b",
      currency: "USD",
      itemsSold: 4,
      netSales: 7400,
      orders: 2,
    },
  ]);

  const hourly = buildFilteredProductSalesHourlyTotals({
    orders,
    date: "2026-12-20",
    timeZone: "UTC",
    productByVariant,
    includeVariant: includeProductA,
  });
  expect(hourly).toHaveLength(24);
  expect(hourly.find(({ hour }) => hour === "10:00")?.totalsByCurrency).toEqual([
    { currency: "USD", itemsSold: 2, netSales: 2000, orders: 1 },
  ]);
  expect(hourly.find(({ hour }) => hour === "11:00")?.totalsByCurrency).toEqual([
    { currency: "USD", itemsSold: 1, netSales: 1500, orders: 1 },
  ]);
  const hourlyByProduct = buildFilteredProductSalesHourlyTotalsByProduct({
    orders,
    date: "2026-12-20",
    timeZone: "UTC",
    productByVariant,
    includeProduct: includeSelectedProducts,
  });
  expect(hourlyByProduct).toHaveLength(24);
  expect(hourlyByProduct.find(({ hour }) => hour === "10:00")?.totalsByProductCurrency).toEqual([
    {
      productId: "product-a",
      currency: "USD",
      itemsSold: 2,
      netSales: 2000,
      orders: 1,
    },
    {
      productId: "product-b",
      currency: "USD",
      itemsSold: 1,
      netSales: 5000,
      orders: 1,
    },
  ]);
});

it("aggregates a product once per order across variants and retains repeated local-hour slots", () => {
  const orders = [
    {
      orderId: "multi-variant-order",
      placedAt: "2026-11-01T05:30:00.000Z",
      status: "paid",
      paymentStatus: "paid",
      currency: "USD",
      refundedAmount: 0,
      items: [
        { variantId: "variant-blue", quantity: 1, unitAmount: 1000 },
        { variantId: "variant-white", quantity: 1, unitAmount: 500 },
      ],
      pricingSnapshot: { currency: "USD" },
      refundLedger: { orderId: "multi-variant-order", entries: [] },
    },
    {
      orderId: "second-variant-order",
      placedAt: "2026-11-01T06:30:00.000Z",
      status: "paid",
      paymentStatus: "paid",
      currency: "USD",
      refundedAmount: 0,
      items: [{ variantId: "variant-white", quantity: 2, unitAmount: 1000 }],
      pricingSnapshot: { currency: "USD" },
      refundLedger: { orderId: "second-variant-order", entries: [] },
    },
  ];
  const productByVariant = new Map([
    ["variant-blue", "product-a"],
    ["variant-white", "product-a"],
  ]);
  expect(
    buildFilteredProductSalesDailyTotalsByProduct({
      orders,
      startDate: "2026-11-01",
      endDate: "2026-11-01",
      timeZone: "America/New_York",
      productByVariant,
      includeProduct: includeProductAById,
    }),
  ).toEqual([
    {
      date: "2026-11-01",
      productId: "product-a",
      currency: "USD",
      itemsSold: 4,
      netSales: 3500,
      orders: 2,
    },
  ]);

  const hourly = buildFilteredProductSalesHourlyTotalsByProduct({
    orders,
    date: "2026-11-01",
    timeZone: "America/New_York",
    productByVariant,
    includeProduct: includeProductAById,
  });
  expect(hourly).toHaveLength(25);
  expect(
    hourly
      .filter(({ hour }) => hour === "01:00")
      .map(({ utcOffset, totalsByProductCurrency }) => ({
        utcOffset,
        totalsByProductCurrency,
      })),
  ).toEqual([
    {
      utcOffset: "-04:00",
      totalsByProductCurrency: [
        { productId: "product-a", currency: "USD", itemsSold: 2, netSales: 1500, orders: 1 },
      ],
    },
    {
      utcOffset: "-05:00",
      totalsByProductCurrency: [
        { productId: "product-a", currency: "USD", itemsSold: 2, netSales: 2000, orders: 1 },
      ],
    },
  ]);
  expect(JSON.stringify(hourly)).not.toContain("multi-variant-order");
});

it("returns zero-filled hourly slots with currency-separated store-local totals", () => {
  const hourlyTotals = buildProductSalesHourlyTotals({
    date: "2026-12-20",
    timeZone: "UTC",
    orders: [
      {
        orderId: "hourly-usd",
        placedAt: "2026-12-20T01:15:00.000Z",
        status: "processing",
        paymentStatus: "paid",
        currency: "USD",
        refundedAmount: 0,
        items: [{ variantId: "mug-blue", quantity: 2, unitAmount: 1250 }],
        pricingSnapshot: { currency: "USD" },
        refundLedger: { orderId: "hourly-usd", entries: [] },
      },
      {
        orderId: "hourly-eur",
        placedAt: "2026-12-20T01:45:00.000Z",
        status: "paid",
        paymentStatus: "paid",
        currency: "EUR",
        refundedAmount: 0,
        items: [{ variantId: "teapot", quantity: 1, unitAmount: 900 }],
        pricingSnapshot: { currency: "EUR" },
        refundLedger: { orderId: "hourly-eur", entries: [] },
      },
      {
        orderId: "hourly-failed",
        placedAt: "2026-12-20T02:15:00.000Z",
        status: "failed",
        paymentStatus: "failed",
        currency: "USD",
        refundedAmount: 0,
        items: [{ variantId: "mug-blue", quantity: 1, unitAmount: 5000 }],
        pricingSnapshot: { currency: "USD" },
        refundLedger: { orderId: "hourly-failed", entries: [] },
      },
    ],
  });

  expect(hourlyTotals).toHaveLength(24);
  expect(hourlyTotals.find(({ hour }) => hour === "01:00")).toEqual({
    hour: "01:00",
    utcOffset: "+00:00",
    totalsByCurrency: [
      { currency: "EUR", itemsSold: 1, netSales: 900, orders: 1 },
      { currency: "USD", itemsSold: 2, netSales: 2500, orders: 1 },
    ],
  });
  expect(hourlyTotals.find(({ hour }) => hour === "02:00")).toEqual({
    hour: "02:00",
    utcOffset: "+00:00",
    totalsByCurrency: [],
  });
});

it("keeps skipped and repeated daylight-saving hours distinct in the store time zone", () => {
  const springSlots = buildProductSalesHourlyTotals({
    date: "2026-03-08",
    timeZone: "America/New_York",
    orders: [],
  });
  expect(springSlots).toHaveLength(23);
  expect(springSlots.map(({ hour, utcOffset }) => `${hour} ${utcOffset}`)).not.toContain(
    "02:00 -05:00",
  );

  const fallSlots = buildProductSalesHourlyTotals({
    date: "2026-11-01",
    timeZone: "America/New_York",
    orders: [
      {
        orderId: "fall-first-hour",
        placedAt: "2026-11-01T05:30:00.000Z",
        status: "processing",
        paymentStatus: "paid",
        currency: "USD",
        refundedAmount: 0,
        items: [{ variantId: "mug-blue", quantity: 1, unitAmount: 1000 }],
        pricingSnapshot: { currency: "USD" },
        refundLedger: { orderId: "fall-first-hour", entries: [] },
      },
      {
        orderId: "fall-second-hour",
        placedAt: "2026-11-01T06:30:00.000Z",
        status: "processing",
        paymentStatus: "paid",
        currency: "USD",
        refundedAmount: 0,
        items: [{ variantId: "mug-blue", quantity: 2, unitAmount: 1000 }],
        pricingSnapshot: { currency: "USD" },
        refundLedger: { orderId: "fall-second-hour", entries: [] },
      },
    ],
  });
  expect(fallSlots).toHaveLength(25);
  expect(
    fallSlots
      .filter(({ hour }) => hour === "01:00")
      .map(({ utcOffset, totalsByCurrency }) => ({
        utcOffset,
        totalsByCurrency,
      })),
  ).toEqual([
    {
      utcOffset: "-04:00",
      totalsByCurrency: [{ currency: "USD", itemsSold: 1, netSales: 1000, orders: 1 }],
    },
    {
      utcOffset: "-05:00",
      totalsByCurrency: [{ currency: "USD", itemsSold: 2, netSales: 2000, orders: 1 }],
    },
  ]);
});

it("fails closed when report discovery returns an order outside the requested local date", () => {
  expect(() =>
    buildProductSalesHourlyTotals({
      date: "2026-12-20",
      timeZone: "UTC",
      orders: [
        {
          orderId: "out-of-range-order",
          placedAt: "2026-12-21T00:00:00.000Z",
          status: "paid",
          paymentStatus: "paid",
          currency: "USD",
          refundedAmount: 0,
          items: [{ variantId: "mug-blue", quantity: 1, unitAmount: 1000 }],
          pricingSnapshot: { currency: "USD" },
          refundLedger: { orderId: "out-of-range-order", entries: [] },
        },
      ],
    }),
  ).toThrow("Authorized product report discovery is unavailable.");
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

it("rolls variant sales up to parent products with distinct orders and currency-separated totals", () => {
  const report = buildProductSalesReport({
    startDate: "2026-12-20",
    endDate: "2026-12-20",
    timeZone: "UTC",
    productByVariant: new Map([
      ["mug-blue", "mug"],
      ["mug-white", "mug"],
      ["orphan-variant", null],
    ]),
    orders: [
      {
        orderId: "mug-order-one",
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
        refundLedger: { orderId: "mug-order-one", entries: [] },
      },
      {
        orderId: "mug-order-two",
        placedAt: "2026-12-20T11:00:00.000Z",
        status: "paid",
        paymentStatus: "paid",
        currency: "USD",
        refundedAmount: 0,
        items: [{ variantId: "mug-blue", quantity: 1, unitAmount: 1000 }],
        pricingSnapshot: { currency: "USD" },
        refundLedger: { orderId: "mug-order-two", entries: [] },
      },
      {
        orderId: "orphan-order",
        placedAt: "2026-12-20T12:00:00.000Z",
        status: "processing",
        paymentStatus: "paid",
        currency: "EUR",
        refundedAmount: 0,
        items: [{ variantId: "orphan-variant", quantity: 2, unitAmount: 300 }],
        pricingSnapshot: { currency: "EUR" },
        refundLedger: { orderId: "orphan-order", entries: [] },
      },
      {
        orderId: "mug-order-eur",
        placedAt: "2026-12-20T13:00:00.000Z",
        status: "processing",
        paymentStatus: "paid",
        currency: "EUR",
        refundedAmount: 0,
        items: [{ variantId: "mug-blue", quantity: 1, unitAmount: 700 }],
        pricingSnapshot: { currency: "EUR" },
        refundLedger: { orderId: "mug-order-eur", entries: [] },
      },
    ],
  });

  expect(report.productItems).toEqual([
    {
      productId: null,
      currency: "EUR",
      variationsSold: 1,
      itemsSold: 2,
      netSales: 600,
      orders: 1,
    },
    {
      productId: "mug",
      currency: "EUR",
      variationsSold: 1,
      itemsSold: 1,
      netSales: 700,
      orders: 1,
    },
    {
      productId: "mug",
      currency: "USD",
      variationsSold: 2,
      itemsSold: 4,
      netSales: 3500,
      orders: 2,
    },
  ]);
});
