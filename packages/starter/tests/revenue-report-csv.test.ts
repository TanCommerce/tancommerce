import { expect, it } from "vite-plus/test";
import { revenueReportCsv } from "../src/revenue-report-csv.ts";

it("exports separate currencies, incomplete amounts and formula-safe text", () => {
  const csv = revenueReportCsv({
    startDate: "2026-12-20",
    endDate: "2026-12-21",
    timeZone: '=HYPERLINK("unsafe")',
    dateBasis: "payment_recorded",
    interval: "day",
    totalsByCurrency: [
      {
        currency: "USD",
        orders: 1,
        ordersMissingSnapshot: 1,
        ordersMissingRefundAllocation: 0,
        ordersWithUnsupportedFees: 0,
        ordersMissingItemQuantity: 1,
        ordersMissingCouponIdentity: 0,
        complete: false,
        itemsSold: null,
        couponCount: null,
        grossSales: null,
        returns: null,
        coupons: null,
        netSales: null,
        taxes: null,
        shipping: null,
        totalSales: null,
      },
      {
        currency: "EUR",
        orders: 2,
        ordersMissingSnapshot: 0,
        ordersMissingRefundAllocation: 0,
        ordersWithUnsupportedFees: 0,
        ordersMissingItemQuantity: 0,
        ordersMissingCouponIdentity: 0,
        complete: true,
        itemsSold: 2,
        couponCount: 1,
        grossSales: 10_000,
        returns: 500,
        coupons: 1000,
        netSales: 8500,
        taxes: 900,
        shipping: 2000,
        totalSales: 11_400,
      },
    ],
    totalsByInterval: [
      { intervalStart: "2026-12-19", totalsByCurrency: [] },
      {
        intervalStart: "2026-12-20",
        totalsByCurrency: [
          {
            currency: "EUR",
            orders: 1,
            ordersMissingSnapshot: 0,
            ordersMissingRefundAllocation: 0,
            ordersWithUnsupportedFees: 0,
            ordersMissingItemQuantity: 0,
            ordersMissingCouponIdentity: 0,
            complete: true,
            itemsSold: 1,
            couponCount: 0,
            grossSales: 5000,
            returns: 0,
            coupons: 0,
            netSales: 5000,
            taxes: 0,
            shipping: 0,
            totalSales: 5000,
          },
        ],
      },
    ],
  });
  expect(csv).toContain("'=HYPERLINK");
  expect(csv).toContain(
    '"2026-12-20","2026-12-21","summary","day","","\'=HYPERLINK(""unsafe"")","paid","USD","1","false","1","0","0","1","0","","","","","","","","","",""',
  );
  expect(csv).toContain(
    '"2026-12-20","2026-12-21","summary","day","","\'=HYPERLINK(""unsafe"")","paid","EUR","2","true","0","0","0","0","0","2","1","10000","500","1000","8500","900","2000","11400"',
  );
  expect(csv).toContain(
    '"2026-12-20","2026-12-21","interval","day","2026-12-20","\'=HYPERLINK(""unsafe"")","paid","EUR","1","true","0","0","0","0","0","1","0","5000","0","0","5000","0","0","5000"',
  );
  expect(csv).toContain(
    '"2026-12-20","2026-12-21","interval","day","2026-12-19","\'=HYPERLINK(""unsafe"")","paid","","0","true","0","0","0","0","0","","","","","","","","","",""',
  );
  expect(csv.endsWith("\r\n")).toBe(true);
});

it("exports coupon-segment totals and interval rows", () => {
  const total = {
    currency: "USD",
    orders: 1,
    ordersMissingSnapshot: 0,
    ordersMissingRefundAllocation: 0,
    ordersWithUnsupportedFees: 0,
    ordersMissingItemQuantity: 0,
    ordersMissingCouponIdentity: 0,
    complete: true,
    itemsSold: 1,
    couponCount: 1,
    grossSales: 10_000,
    returns: 0,
    coupons: 1000,
    netSales: 9000,
    taxes: 0,
    shipping: 0,
    totalSales: 9000,
  };
  const csv = revenueReportCsv({
    startDate: "2026-12-20",
    endDate: "2026-12-20",
    timeZone: "UTC",
    dateBasis: "payment_recorded",
    interval: "day",
    totalsByCurrency: [total],
    segments: [
      { segmentId: '=HYPERLINK("unsafe")', segmentLabel: "Save10", totalsByCurrency: [total] },
    ],
    totalsByInterval: [
      {
        intervalStart: "2026-12-20",
        totalsByCurrency: [total],
        segments: [
          { segmentId: '=HYPERLINK("unsafe")', segmentLabel: "Save10", totalsByCurrency: [total] },
        ],
      },
    ],
  });

  expect(csv).toContain('"Segment ID","Segment label"');
  expect(csv).toContain('"segment","day","","UTC","paid","USD"');
  expect(csv).toContain('"segment_interval","day","2026-12-20","UTC","paid","USD"');
  expect(csv).toContain("'=HYPERLINK");
  expect(csv.split("'=HYPERLINK")).toHaveLength(3);
});

it("preserves negative refund-only item quantities in CSV", () => {
  const csv = revenueReportCsv({
    startDate: "2026-12-20",
    endDate: "2026-12-20",
    timeZone: "UTC",
    dateBasis: "payment_recorded",
    interval: "day",
    totalsByCurrency: [],
    totalsByInterval: [
      {
        intervalStart: "2026-12-20",
        totalsByCurrency: [
          {
            currency: "USD",
            orders: 0,
            ordersMissingSnapshot: 0,
            ordersMissingRefundAllocation: 0,
            ordersWithUnsupportedFees: 0,
            ordersMissingItemQuantity: 0,
            ordersMissingCouponIdentity: 0,
            complete: true,
            itemsSold: -1,
            couponCount: 0,
            grossSales: 0,
            returns: 900,
            coupons: 0,
            netSales: -900,
            taxes: 0,
            shipping: 0,
            totalSales: -900,
          },
        ],
      },
    ],
  });

  expect(csv).toContain(',"-1","0","0","900","0","-900","0","0","-900"');
});
