import { expect, it } from "vite-plus/test";
import { orderProfitReportCsv } from "../src/order-profit-report-csv.ts";

it("exports separate currencies, missing values and safe text", () => {
  const csv = orderProfitReportCsv({
    startDate: "2026-12-20",
    endDate: "2026-12-21",
    timeZone: '=HYPERLINK("bad")',
    totalsByCurrency: [
      {
        currency: "USD",
        orders: 1,
        ordersMissingSales: 1,
        ordersMissingCost: 0,
        netSales: null,
        costOfGoods: 2000,
        grossProfit: null,
      },
      {
        currency: "EUR",
        orders: 1,
        ordersMissingSales: 0,
        ordersMissingCost: 0,
        netSales: 100,
        costOfGoods: 200,
        grossProfit: -100,
      },
    ],
  });
  expect(csv).toContain('"\'=HYPERLINK(""bad"")"');
  expect(csv).toContain('"USD","1","1","0","","2000",""');
  expect(csv).toContain('"EUR","1","0","0","100","200","-100"');
  expect(csv.endsWith("\r\n")).toBe(true);
});
