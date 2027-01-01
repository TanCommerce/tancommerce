import { expect, it } from "vite-plus/test";
import { buildCustomerOrdersReport } from "../src/customer-orders-report.ts";

it("counts eligible account and guest orders by the store-local placement date", () => {
  const report = buildCustomerOrdersReport({
    startDate: "2026-03-08",
    endDate: "2026-03-09",
    timeZone: "America/New_York",
    orders: [
      {
        orderId: "account-before-dst-boundary",
        placedAt: "2026-03-08T04:59:59.999Z",
        status: "processing",
        shopperKind: "account",
      },
      {
        orderId: "account-at-local-day-start",
        placedAt: "2026-03-08T05:00:00.000Z",
        status: "processing",
        shopperKind: "account",
        customerEmail: " Repeat@example.test ",
      },
      {
        orderId: "guest-before-dst-boundary",
        placedAt: "2026-03-09T03:59:59.999Z",
        status: "on-hold",
        shopperKind: "guest",
        customerEmail: "repeat@example.test",
      },
      {
        orderId: "guest-after-dst-boundary",
        placedAt: "2026-03-09T04:00:00.000Z",
        status: "fulfilled",
        shopperKind: "guest",
        customerEmail: "guest@example.test",
      },
      {
        orderId: "paid-but-unfulfilled",
        placedAt: "2026-03-08T12:00:00.000Z",
        status: "paid",
        shopperKind: "account",
      },
      {
        orderId: "cancelled",
        placedAt: "2026-03-08T12:00:00.000Z",
        status: "cancelled",
        shopperKind: "guest",
      },
      {
        orderId: "legacy-order",
        placedAt: "2026-03-09T14:00:00.000Z",
        status: "fulfilled",
      },
    ],
  });

  expect(report).toEqual({
    startDate: "2026-03-08",
    endDate: "2026-03-09",
    timeZone: "America/New_York",
    dateBasis: "order_placement",
    eligibleOrderStatuses: ["on-hold", "processing", "fulfilled"],
    ordersIncluded: 4,
    byShopperKind: { accountOrders: 1, guestOrders: 2, unclassifiedOrders: 1 },
    uniqueEmailAddresses: 2,
    ordersWithEmail: 3,
    byDate: [
      {
        date: "2026-03-08",
        accountOrders: 1,
        guestOrders: 1,
        unclassifiedOrders: 0,
        ordersWithEmail: 2,
        uniqueEmailAddresses: 1,
      },
      {
        date: "2026-03-09",
        accountOrders: 0,
        guestOrders: 1,
        unclassifiedOrders: 1,
        ordersWithEmail: 1,
        uniqueEmailAddresses: 1,
      },
    ],
    complete: false,
  });
});

it("ignores malformed email values without returning raw customer addresses", () => {
  const report = buildCustomerOrdersReport({
    startDate: "2026-03-08",
    endDate: "2026-03-08",
    timeZone: "UTC",
    orders: [
      {
        orderId: "invalid-email",
        placedAt: "2026-03-08T12:00:00.000Z",
        status: "processing",
        shopperKind: "account",
        customerEmail: "not-an-email",
      },
    ],
  });

  expect(report).toMatchObject({ uniqueEmailAddresses: 0, ordersWithEmail: 0 });
  expect(JSON.stringify(report)).not.toContain("not-an-email");
});

it("rejects invalid ranges, time zones, invalid placement dates, and duplicate orders", () => {
  expect(() =>
    buildCustomerOrdersReport({
      startDate: "2026-03-09",
      endDate: "2026-03-08",
      timeZone: "UTC",
      orders: [],
    }),
  ).toThrow("date range is invalid");
  expect(() =>
    buildCustomerOrdersReport({
      startDate: "2026-03-08",
      endDate: "2026-03-08",
      timeZone: "Invalid/Zone",
      orders: [],
    }),
  ).toThrow("date range is invalid");
  expect(() =>
    buildCustomerOrdersReport({
      startDate: "2026-03-08",
      endDate: "2026-03-08",
      timeZone: "UTC",
      orders: [
        { orderId: "duplicate", placedAt: "2026-03-08T12:00:00.000Z", status: "processing" },
        { orderId: "duplicate", placedAt: "2026-03-08T13:00:00.000Z", status: "processing" },
      ],
    }),
  ).toThrow("duplicate order");
  expect(() =>
    buildCustomerOrdersReport({
      startDate: "2026-03-08",
      endDate: "2026-03-08",
      timeZone: "UTC",
      orders: [{ orderId: "invalid-date", placedAt: "invalid", status: "processing" }],
    }),
  ).toThrow("placement time is unavailable");
});
