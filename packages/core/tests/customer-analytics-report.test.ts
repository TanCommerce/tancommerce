import { expect, it } from "vite-plus/test";
import { buildCustomerAnalyticsReport } from "../src/customer-analytics-report.ts";

it("groups account and guest orders by normalized email and currency", () => {
  const report = buildCustomerAnalyticsReport({
    startDate: "2026-03-01",
    endDate: "2026-03-31",
    timeZone: "UTC",
    orders: [
      {
        orderId: "account-order",
        placedAt: "2026-03-02T10:00:00.000Z",
        status: "fulfilled",
        customerEmail: " Shopper@example.test ",
        amount: 2001,
        refundedAmount: 1,
        currency: "USD",
      },
      {
        orderId: "guest-order",
        placedAt: "2026-03-03T10:00:00.000Z",
        status: "processing",
        customerEmail: "shopper@EXAMPLE.test",
        amount: 1000,
        refundedAmount: 0,
        currency: "USD",
      },
      {
        orderId: "other-currency",
        placedAt: "2026-03-04T10:00:00.000Z",
        status: "on-hold",
        customerEmail: "shopper@example.test",
        amount: 800,
        refundedAmount: 0,
        currency: "EUR",
      },
      {
        orderId: "cancelled-order",
        placedAt: "2026-03-05T10:00:00.000Z",
        status: "cancelled",
        customerEmail: "shopper@example.test",
        amount: 500,
        refundedAmount: 0,
        currency: "USD",
      },
    ],
  });

  expect(report.identityBasis).toBe("normalized_order_email");
  expect(report.spendBasis).toBe("order_amount_less_recorded_refunds");
  expect(report.customers).toEqual([
    {
      email: "shopper@example.test",
      currency: "EUR",
      orderCount: 1,
      totalSpend: 800,
      averageOrderValue: 800,
      firstOrderAt: "2026-03-04",
      lastOrderAt: "2026-03-04",
    },
    {
      email: "shopper@example.test",
      currency: "USD",
      orderCount: 2,
      totalSpend: 3000,
      averageOrderValue: 1500,
      firstOrderAt: "2026-03-02",
      lastOrderAt: "2026-03-03",
    },
  ]);
});

it("omits missing or malformed emails and excludes orders outside the date range", () => {
  const report = buildCustomerAnalyticsReport({
    startDate: "2026-03-08",
    endDate: "2026-03-08",
    timeZone: "America/New_York",
    orders: [
      {
        orderId: "before-local-start",
        placedAt: "2026-03-08T04:59:59.999Z",
        status: "processing",
        customerEmail: "shopper@example.test",
        amount: 500,
        refundedAmount: 0,
        currency: "USD",
      },
      {
        orderId: "invalid-email",
        placedAt: "2026-03-08T12:00:00.000Z",
        status: "fulfilled",
        customerEmail: "invalid",
        amount: 500,
        refundedAmount: 0,
        currency: "USD",
      },
      {
        orderId: "missing-email",
        placedAt: "2026-03-08T13:00:00.000Z",
        status: "fulfilled",
        amount: 500,
        refundedAmount: 0,
        currency: "USD",
      },
    ],
  });

  expect(report).toMatchObject({ customers: [], customerCount: 0 });
});

it("fails closed for duplicate orders, malformed money, reversed refunds, and invalid ranges", () => {
  const base = {
    orderId: "order-1",
    placedAt: "2026-03-08T12:00:00.000Z",
    status: "processing",
    customerEmail: "shopper@example.test",
    amount: 1000,
    refundedAmount: 0,
    currency: "USD",
  };
  const build = (orders: Array<typeof base>, startDate = "2026-03-08", endDate = "2026-03-08") =>
    buildCustomerAnalyticsReport({ orders, startDate, endDate, timeZone: "UTC" });

  expect(() => build([base, { ...base }])).toThrow("duplicate or invalid order");
  expect(() => build([{ ...base, refundedAmount: 1001 }])).toThrow("money is unavailable");
  expect(() => build([{ ...base, currency: "usd" }])).toThrow("money is unavailable");
  expect(() => build([base], "2026-03-09", "2026-03-08")).toThrow("date range is invalid");
});

it("filters, sorts within currency, and paginates with a deterministic cursor", () => {
  const orders = [
    {
      orderId: "alpha-low",
      placedAt: "2026-03-08T12:00:00.000Z",
      status: "processing",
      customerEmail: "alpha@example.test",
      amount: 1000,
      refundedAmount: 0,
      currency: "USD",
    },
    {
      orderId: "alpha-high",
      placedAt: "2026-03-08T13:00:00.000Z",
      status: "processing",
      customerEmail: "alpha@example.test",
      amount: 3000,
      refundedAmount: 0,
      currency: "USD",
    },
    {
      orderId: "beta",
      placedAt: "2026-03-08T14:00:00.000Z",
      status: "fulfilled",
      customerEmail: "beta@example.test",
      amount: 9000,
      refundedAmount: 0,
      currency: "EUR",
    },
  ];
  const first = buildCustomerAnalyticsReport({
    orders,
    startDate: "2026-03-08",
    endDate: "2026-03-08",
    timeZone: "UTC",
    search: "ALPHA",
    sortBy: "totalSpend",
    direction: "desc",
    limit: 1,
  });
  expect(first).toMatchObject({
    customerCount: 1,
    customers: [{ email: "alpha@example.test", totalSpend: 4000 }],
    nextCursor: null,
  });

  const all = buildCustomerAnalyticsReport({
    orders,
    startDate: "2026-03-08",
    endDate: "2026-03-08",
    timeZone: "UTC",
    sortBy: "totalSpend",
    direction: "desc",
    limit: 1,
  });
  expect(all.customers[0]?.currency).toBe("EUR");
  expect(all.nextCursor).toBe("1");
  const second = buildCustomerAnalyticsReport({
    orders,
    startDate: "2026-03-08",
    endDate: "2026-03-08",
    timeZone: "UTC",
    sortBy: "totalSpend",
    direction: "desc",
    limit: 1,
    cursor: all.nextCursor ?? undefined,
  });
  expect(second.customers[0]?.currency).toBe("USD");
  expect(second.nextCursor).toBeNull();
  expect(() =>
    buildCustomerAnalyticsReport({
      orders,
      startDate: "2026-03-08",
      endDate: "2026-03-08",
      timeZone: "UTC",
      cursor: "-1",
    }),
  ).toThrow("pagination or search is invalid");
});
