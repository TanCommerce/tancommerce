import { expect, it } from "vite-plus/test";
import { buildCouponSalesReport } from "../src/coupon-sales-report.ts";

function couponSalesTestOrder(orderId: string, couponCode: string, discount: number) {
  return {
    orderId,
    placedAt: "2026-12-21T10:00:00.000Z",
    status: "processing",
    paymentStatus: "paid",
    currency: "USD",
    pricingSnapshot: {
      currency: "USD",
      adjustments: { discount },
      coupon: { code: couponCode, discount },
    },
  };
}

it("reconciles coupon orders and discounts by code and currency", () => {
  const report = buildCouponSalesReport({
    startDate: "2026-12-21",
    endDate: "2026-12-21",
    timeZone: "UTC",
    orders: [
      {
        orderId: "order-a",
        placedAt: "2026-12-21T10:00:00.000Z",
        status: "processing",
        paymentStatus: "paid",
        currency: "USD",
        pricingSnapshot: {
          currency: "USD",
          adjustments: { discount: 700 },
          coupons: [
            { code: "SAVE10", discount: 500 },
            { code: "WELCOME", discount: 200 },
          ],
        },
      },
      {
        orderId: "order-b",
        placedAt: "2026-12-21T11:00:00.000Z",
        status: "refunded",
        paymentStatus: "refunded",
        currency: "USD",
        pricingSnapshot: {
          currency: "USD",
          adjustments: { discount: 300 },
          coupon: { code: "SAVE10", discount: 300 },
        },
      },
      {
        orderId: "order-c",
        placedAt: "2026-12-21T12:00:00.000Z",
        status: "cancelled",
        paymentStatus: "failed",
        currency: "USD",
        pricingSnapshot: {
          currency: "USD",
          adjustments: { discount: 900 },
          coupon: { code: "SAVE10", discount: 900 },
        },
      },
      {
        orderId: "order-d",
        placedAt: "2026-12-21T13:00:00.000Z",
        status: "fulfilled",
        paymentStatus: "paid",
        currency: "EUR",
        pricingSnapshot: {
          currency: "EUR",
          adjustments: { discount: 1000 },
          coupon: { code: "SAVE10", discount: 1000 },
        },
      },
      {
        orderId: "order-e",
        placedAt: "2026-12-21T14:00:00.000Z",
        status: "processing",
        paymentStatus: "paid",
        currency: "USD",
        pricingSnapshot: { currency: "USD", adjustments: { discount: 0 } },
      },
      {
        orderId: "order-g",
        placedAt: "2026-12-21T14:30:00.000Z",
        status: "fulfilled",
        paymentStatus: "no_payment_required",
        currency: "USD",
        pricingSnapshot: {
          currency: "USD",
          adjustments: { discount: 0 },
          coupon: { code: "FREE-SHIP", discount: 0 },
        },
      },
      {
        orderId: "order-f",
        placedAt: "2026-12-21T15:00:00.000Z",
        status: "paid",
        paymentStatus: "paid",
        currency: "USD",
        pricingSnapshot: undefined,
      },
    ],
  });

  expect(report).toMatchObject({
    ordersIncluded: 6,
    ordersMissingCouponSnapshot: 1,
    complete: false,
    totalsByCurrency: [
      { currency: "EUR", discountedOrders: 1, amountDiscounted: 1000 },
      { currency: "USD", discountedOrders: 3, amountDiscounted: 1000 },
    ],
    items: [
      { couponCode: "SAVE10", currency: "EUR", orders: 1, amountDiscounted: 1000 },
      { couponCode: "SAVE10", currency: "USD", orders: 2, amountDiscounted: 800 },
      { couponCode: "WELCOME", currency: "USD", orders: 1, amountDiscounted: 200 },
      { couponCode: "FREE-SHIP", currency: "USD", orders: 1, amountDiscounted: 0 },
    ],
  });
});

it("applies coupon search, exact selection, deterministic sorting, and paging", () => {
  const orders = [
    couponSalesTestOrder("order-a", "ALPHA", 100),
    couponSalesTestOrder("order-b", "BETA", 500),
    couponSalesTestOrder("order-c", "GAMMA", 300),
  ];

  expect(
    buildCouponSalesReport({
      startDate: "2026-12-21",
      endDate: "2026-12-21",
      timeZone: "UTC",
      orders,
      search: "A",
      sortBy: "couponCode",
      direction: "asc",
      limit: 1,
    }),
  ).toMatchObject({
    items: [{ couponCode: "ALPHA" }],
    nextCursor: "1",
  });
  expect(
    buildCouponSalesReport({
      startDate: "2026-12-21",
      endDate: "2026-12-21",
      timeZone: "UTC",
      orders,
      couponCode: "beta",
      sortBy: "orders",
      direction: "desc",
    }).items,
  ).toEqual([{ couponCode: "BETA", currency: "USD", orders: 1, amountDiscounted: 500 }]);
});

it("compares multiple selected coupon codes without changing whole-store totals", () => {
  const report = buildCouponSalesReport({
    startDate: "2026-12-21",
    endDate: "2026-12-21",
    timeZone: "UTC",
    orders: [
      couponSalesTestOrder("order-save-usd", "SAVE10", 500),
      couponSalesTestOrder("order-welcome-usd", "WELCOME", 200),
      {
        ...couponSalesTestOrder("order-save-eur", "SAVE10", 1000),
        currency: "EUR",
        pricingSnapshot: {
          currency: "EUR",
          adjustments: { discount: 1000 },
          coupon: { code: "SAVE10", discount: 1000 },
        },
      },
      couponSalesTestOrder("order-unselected", "OTHER", 300),
    ],
    couponCodes: ["save10", "welcome"],
    sortBy: "couponCode",
    direction: "asc",
  });

  expect(report).toMatchObject({
    totalsByCurrency: [
      { currency: "EUR", discountedOrders: 1, amountDiscounted: 1000 },
      { currency: "USD", discountedOrders: 3, amountDiscounted: 1000 },
    ],
    items: [
      { couponCode: "SAVE10", currency: "EUR", orders: 1, amountDiscounted: 1000 },
      { couponCode: "SAVE10", currency: "USD", orders: 1, amountDiscounted: 500 },
      { couponCode: "WELCOME", currency: "USD", orders: 1, amountDiscounted: 200 },
    ],
  });
  expect(report.items.some(({ couponCode }) => couponCode === "OTHER")).toBe(false);
});

it("uses store-local order dates and rejects inconsistent saved coupon totals", () => {
  const base = {
    orderId: "order-a",
    placedAt: "2026-12-22T01:00:00.000Z",
    status: "processing",
    paymentStatus: "paid",
    currency: "USD",
  };
  const report = buildCouponSalesReport({
    startDate: "2026-12-21",
    endDate: "2026-12-21",
    timeZone: "America/Los_Angeles",
    orders: [
      {
        ...base,
        pricingSnapshot: {
          currency: "USD",
          adjustments: { discount: 250 },
          coupon: { code: "NIGHT", discount: 250 },
        },
      },
    ],
  });
  expect(report.items).toEqual([
    { couponCode: "NIGHT", currency: "USD", orders: 1, amountDiscounted: 250 },
  ]);

  expect(() =>
    buildCouponSalesReport({
      startDate: "2026-12-21",
      endDate: "2026-12-21",
      timeZone: "UTC",
      orders: [
        {
          ...base,
          placedAt: "2026-12-21T10:00:00.000Z",
          pricingSnapshot: {
            currency: "USD",
            adjustments: { discount: 300 },
            coupon: { code: "NIGHT", discount: 250 },
          },
        },
      ],
    }),
  ).toThrow("does not match");
});

it("does not expose order, customer, payment, or provider identifiers", () => {
  const report = buildCouponSalesReport({
    startDate: "2026-12-21",
    endDate: "2026-12-21",
    timeZone: "UTC",
    orders: [
      {
        orderId: "private-order-id",
        placedAt: "2026-12-21T10:00:00.000Z",
        status: "paid",
        paymentStatus: "paid",
        currency: "USD",
        pricingSnapshot: {
          currency: "USD",
          adjustments: { discount: 100 },
          coupon: { code: "PRIVATE-CODE", discount: 100 },
        },
      },
    ],
  });
  const output = JSON.stringify(report);
  expect(output).not.toContain("private-order-id");
  expect(output).not.toContain("customer@example.test");
  expect(output).not.toContain("pi_private");
});
