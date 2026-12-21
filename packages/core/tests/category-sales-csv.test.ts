import { expect, it } from "vite-plus/test";
import {
  buildCategorySalesCsvExport,
  CATEGORY_SALES_CSV_MAX_ROWS,
} from "../src/category-sales-csv.ts";

const report = {
  startDate: "2026-12-20",
  endDate: "2026-12-21",
  timeZone: "Africa/Lagos",
  dateBasis: "order_placement" as const,
  ordersIncluded: 3,
  ordersMissingSalesSnapshot: 1,
  ordersMissingRefundAllocation: 1,
  complete: false,
  totalsByCurrency: [
    { currency: "EUR", itemsSold: 2, netSales: 1800, orders: 1 },
    { currency: "USD", itemsSold: 2, netSales: 4500, orders: 2 },
  ],
  items: [
    {
      categoryId: "category-1",
      categoryName: 'Home, "decor"\nsecond line',
      currency: "USD",
      products: 1,
      itemsSold: 2,
      netSales: 4500,
      orders: 2,
    },
  ],
};

it("exports deterministic CRLF category CSV with totals, filters, and escaped category names", () => {
  const input = {
    report,
    search: "home",
    sortBy: "category" as const,
    direction: "asc" as const,
  };
  const result = buildCategorySalesCsvExport(input);
  const repeated = buildCategorySalesCsvExport(input);

  expect(result).toMatchObject({
    status: "ready",
    fileName: "tancommerce-category-sales-2026-12-20-2026-12-21.csv",
    rowCount: 1,
    complete: false,
    ordersIncluded: 3,
    ordersMissingSalesSnapshot: 1,
    ordersMissingRefundAllocation: 1,
  });
  expect(result.status).toBe("ready");
  if (result.status !== "ready" || repeated.status !== "ready") {
    throw new Error("Expected CSV export to be ready");
  }
  expect(result.csv).toBe(repeated.csv);
  expect(result.csv).toContain(
    "report,2026-12-20,2026-12-21,Africa/Lagos,order_placement,false,3,1,1,home,,category,asc,,,,,,,",
  );
  expect(result.csv).toContain(
    "store_total,2026-12-20,2026-12-21,Africa/Lagos,order_placement,false,3,1,1,home,,category,asc,,,EUR,,2,1800,1",
  );
  expect(result.csv).toContain(
    'category,2026-12-20,2026-12-21,Africa/Lagos,order_placement,false,3,1,1,home,,category,asc,category-1,"Home, ""decor""\nsecond line",USD,1,2,4500,2',
  );
  expect(result.csv.endsWith("\r\n")).toBe(true);
  expect(result.csv.match(/\r\n/g)).toHaveLength(5);
  expect(result.csv).not.toContain("order-1");
  expect(result.csv).not.toContain("shopper@example.test");
});

it("neutralizes spreadsheet formulas in category names and filters", () => {
  const result = buildCategorySalesCsvExport({
    report: {
      ...report,
      timeZone: "=1+1",
      items: [{ ...report.items[0], categoryName: "\t@SUM(A1:A2)" }],
    },
    search: " +cmd|' /C calc'!A0",
    sortBy: "category",
    direction: "asc",
  });

  expect(result.status).toBe("ready");
  if (result.status !== "ready") {
    throw new Error("Expected CSV export to be ready");
  }
  expect(result.csv).toContain("'=1+1");
  expect(result.csv).toContain("' +cmd|' /C calc'!A0");
  expect(result.csv).toContain("'\t@SUM(A1:A2)");
});

it("keeps report metadata when there are no matching category rows", () => {
  const result = buildCategorySalesCsvExport({
    report: { ...report, items: [] },
    sortBy: "itemsSold",
    direction: "desc",
  });

  expect(result).toMatchObject({ status: "ready", rowCount: 0, complete: false });
  if (result.status !== "ready") {
    throw new Error("Expected CSV export to be ready");
  }
  expect(result.csv.match(/\r\n/g)).toHaveLength(4);
});

it("reports the explicit row cap without generating an oversized CSV", () => {
  const items = Array.from({ length: CATEGORY_SALES_CSV_MAX_ROWS + 1 }, (_, index) => ({
    ...report.items[0],
    categoryId: `category-${index}`,
    categoryName: `Category ${index}`,
  }));
  const result = buildCategorySalesCsvExport({
    report: { ...report, items },
    sortBy: "category",
    direction: "asc",
  });

  expect(result).toEqual({
    status: "limit_exceeded",
    rowCount: CATEGORY_SALES_CSV_MAX_ROWS + 1,
    rowLimit: CATEGORY_SALES_CSV_MAX_ROWS,
  });
});
