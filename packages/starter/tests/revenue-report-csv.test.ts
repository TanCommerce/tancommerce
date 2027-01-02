import { expect, it } from "vite-plus/test";
import { revenueReportCsv } from "../src/revenue-report-csv.ts";

it("exports separate currencies, incomplete amounts and formula-safe text", () => {
  const csv = revenueReportCsv({
    startDate: "2026-12-20",
    endDate: "2026-12-21",
    timeZone: '=HYPERLINK("unsafe")',
    totalsByCurrency: [
      {
        currency: "USD",
        orders: 1,
        ordersMissingSnapshot: 1,
        ordersMissingRefundAllocation: 0,
        ordersWithUnsupportedFees: 0,
        complete: false,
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
        complete: true,
        grossSales: 10_000,
        returns: 500,
        coupons: 1000,
        netSales: 8500,
        taxes: 900,
        shipping: 2000,
        totalSales: 11_400,
      },
    ],
    dailyTotalsByDate: [
      {
        date: "2026-12-20",
        totalsByCurrency: [
          {
            currency: "EUR",
            orders: 1,
            ordersMissingSnapshot: 0,
            ordersMissingRefundAllocation: 0,
            ordersWithUnsupportedFees: 0,
            complete: true,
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
  expect(csv).toContain('"\'=HYPERLINK(""unsafe"")"');
  expect(csv).toContain(
    '"2026-12-20","2026-12-21","summary","","\'=HYPERLINK(""unsafe"")","USD","1","false","1","0","0","","","","","","",""',
  );
  expect(csv).toContain(
    '"2026-12-20","2026-12-21","summary","","\'=HYPERLINK(""unsafe"")","EUR","2","true","0","0","0","10000","500","1000","8500","900","2000","11400"',
  );
  expect(csv).toContain(
    '"2026-12-20","2026-12-21","daily","2026-12-20","\'=HYPERLINK(""unsafe"")","EUR","1","true","0","0","0","5000","0","0","5000","0","0","5000"',
  );
  expect(csv.endsWith("\r\n")).toBe(true);
});
