import { expect, it } from "vite-plus/test";
import {
  buildProductSalesCsvExport,
  PRODUCT_SALES_CSV_MAX_ROWS,
} from "../src/product-sales-csv.ts";

const report = {
  startDate: "2026-12-20",
  endDate: "2026-12-21",
  timeZone: "Africa/Lagos",
  dateBasis: "order_placement" as const,
  refundAttribution: "refund_event_date" as const,
  ordersIncluded: 3,
  ordersMissingSalesSnapshot: 1,
  ordersMissingRefundAllocation: 1,
  complete: false,
  items: [
    {
      variantId: "variant-1",
      productId: "product-1",
      productTitle: 'Widget, "blue"\nsecond line',
      sku: "WIDGET-1",
      currency: "USD",
      itemsSold: 2,
      netSales: 4500,
      orders: 2,
    },
  ],
};

it("exports deterministic CRLF CSV with report scope, completeness, and escaped product rows", () => {
  const input = {
    report,
    search: "widget",
    productId: "product-1",
    sortBy: "netSales" as const,
    direction: "desc" as const,
  };
  const result = buildProductSalesCsvExport(input);

  expect(result).toMatchObject({
    status: "ready",
    fileName: "tancommerce-product-sales-2026-12-20-2026-12-21.csv",
    rowCount: 1,
    complete: false,
    ordersIncluded: 3,
    ordersMissingSalesSnapshot: 1,
    ordersMissingRefundAllocation: 1,
  });
  if (result.status !== "ready") {
    throw new Error("Expected CSV export to be ready");
  }
  const repeated = buildProductSalesCsvExport(input);
  expect(repeated.status).toBe("ready");
  if (repeated.status !== "ready") {
    throw new Error("Expected repeated CSV export to be ready");
  }
  expect(result.csv).toBe(repeated.csv);
  expect(result.csv.startsWith("record_type,start_date,end_date,time_zone")).toBe(true);
  expect(result.csv).toContain(
    'product,2026-12-20,2026-12-21,Africa/Lagos,order_placement,refund_event_date,false,3,1,1,widget,product-1,,,netSales,desc,variant-1,product-1,"Widget, ""blue""\nsecond line",WIDGET-1,USD,2,4500,2',
  );
  expect(result.csv.endsWith("\r\n")).toBe(true);
  expect(result.csv.match(/\r\n/g)).toHaveLength(3);
  expect(result.csv).not.toContain("order-1");
  expect(result.csv).not.toContain("shopper@example.test");
});

it("exports product-group SKU values without fabricating variant IDs", () => {
  const result = buildProductSalesCsvExport({
    groupBy: "product",
    report: {
      ...report,
      items: [
        {
          productId: "product-1",
          productTitle: 'Widget, "blue"',
          sku: "WIDGET-PARENT",
          stockState: "tracked",
          stockQuantity: 7,
          stockStatus: "in_stock",
          currency: "USD",
          variationsSold: 2,
          itemsSold: 3,
          netSales: 4100,
          orders: 2,
        },
      ],
    },
    search: "widget",
    productId: "product-1",
    categoryIds: ["category-a"],
    categoryMatch: "any",
    sortBy: "sku",
    direction: "desc",
  });

  expect(result).toMatchObject({
    status: "ready",
    fileName: "tancommerce-product-sales-by-product-2026-12-20-2026-12-21.csv",
    rowCount: 1,
    complete: false,
    ordersMissingSalesSnapshot: 1,
    ordersMissingRefundAllocation: 1,
  });
  if (result.status !== "ready") {
    throw new Error("Expected CSV export to be ready");
  }
  expect(result.csv).toContain(
    "product_id,product_title,sku,currency,variations_sold,items_sold,net_sales_minor_units,orders,stock_state,stock_status,stock_quantity",
  );
  expect(result.csv).toContain(
    'product,2026-12-20,2026-12-21,Africa/Lagos,order_placement,refund_event_date,false,3,1,1,widget,product-1,"[""category-a""]",any,sku,desc,product-1,"Widget, ""blue""",WIDGET-PARENT,USD,2,3,4100,2,tracked,in_stock,7',
  );
  expect(result.csv).not.toContain("variant_id");
  expect(result.csv).not.toContain("variant-1");
  expect(result.csv).not.toContain("WIDGET-1");
  expect(result.csv.endsWith("\r\n")).toBe(true);
});

it("neutralizes spreadsheet formulas in product-group CSV cells", () => {
  const result = buildProductSalesCsvExport({
    groupBy: "product",
    report: {
      ...report,
      items: [
        {
          productId: '=HYPERLINK("https://example.test")',
          productTitle: "\t@SUM(A1:A2)",
          stockState: "untracked",
          stockQuantity: null,
          stockStatus: "in_stock",
          currency: "USD",
          variationsSold: 1,
          itemsSold: 1,
          netSales: 100,
          orders: 1,
        },
      ],
    },
    sortBy: "product",
    direction: "asc",
  });

  expect(result.status).toBe("ready");
  if (result.status !== "ready") {
    throw new Error("Expected CSV export to be ready");
  }
  expect(result.csv).toContain("'=HYPERLINK(");
  expect(result.csv).toContain("'\t@SUM(A1:A2)");
});

it("records category filter IDs and match mode in export metadata and rows", () => {
  const result = buildProductSalesCsvExport({
    report,
    categoryIds: ["category-a", "category-b"],
    categoryMatch: "any",
    sortBy: "itemsSold",
    direction: "desc",
  });

  expect(result.status).toBe("ready");
  if (result.status !== "ready") {
    throw new Error("Expected CSV export to be ready");
  }
  expect(result.csv).toContain(
    'false,3,1,1,,,"[""category-a"",""category-b""]",any,itemsSold,desc,variant-1',
  );
});

it("neutralizes spreadsheet formulas in report text and identifiers", () => {
  const maliciousReport = {
    ...report,
    timeZone: "=1+1",
    items: [
      {
        ...report.items[0],
        variantId: "\t@SUM(A1:A2)",
        productTitle: " +cmd|' /C calc'!A0",
        sku: "-2+3",
      },
    ],
  };
  const result = buildProductSalesCsvExport({
    report: maliciousReport,
    sortBy: "product",
    direction: "asc",
  });

  expect(result.status).toBe("ready");
  if (result.status !== "ready") {
    throw new Error("Expected CSV export to be ready");
  }
  expect(result.csv).toContain("'=1+1");
  expect(result.csv).toContain("'\t@SUM(A1:A2)");
  expect(result.csv).toContain("' +cmd|' /C calc'!A0");
  expect(result.csv).toContain("'-2+3");
});

it("neutralizes spreadsheet formulas after alternate CSV cell separators", () => {
  const result = buildProductSalesCsvExport({
    report: {
      ...report,
      items: [
        {
          ...report.items[0],
          productTitle: "Widget; =1+1",
          sku: "SKU, first line\n\t@SUM(A1:A2)",
        },
      ],
    },
    sortBy: "product",
    direction: "asc",
  });

  expect(result.status).toBe("ready");
  if (result.status !== "ready") {
    throw new Error("Expected CSV export to be ready");
  }
  expect(result.csv).toContain("Widget;' =1+1");
  expect(result.csv).toContain('"SKU, first line\n\'\t@SUM(A1:A2)"');
});

it("keeps report metadata when there are no matching product rows", () => {
  const result = buildProductSalesCsvExport({
    report: { ...report, items: [] },
    sortBy: "itemsSold",
    direction: "desc",
  });

  expect(result).toMatchObject({ status: "ready", rowCount: 0, complete: false });
  if (result.status !== "ready") {
    throw new Error("Expected CSV export to be ready");
  }
  expect(result.csv.split("\r\n")).toHaveLength(3);
  const metadataFields = result.csv.split("\r\n")[1]?.split(",");
  expect(metadataFields).toHaveLength(24);
  expect(metadataFields?.slice(0, 16)).toEqual([
    "report",
    "2026-12-20",
    "2026-12-21",
    "Africa/Lagos",
    "order_placement",
    "refund_event_date",
    "false",
    "3",
    "1",
    "1",
    "",
    "",
    "",
    "",
    "itemsSold",
    "desc",
  ]);
});

it("reports the explicit row cap without generating an oversized CSV", () => {
  const items = Array.from({ length: PRODUCT_SALES_CSV_MAX_ROWS + 1 }, (_, index) => ({
    variantId: `variant-${index}`,
    productId: `product-${index}`,
    productTitle: `Product ${index}`,
    sku: `SKU-${index}`,
    currency: "USD",
    itemsSold: 1,
    netSales: 100,
    orders: 1,
  }));
  const result = buildProductSalesCsvExport({
    report: { ...report, items },
    sortBy: "product",
    direction: "asc",
  });

  expect(result).toEqual({
    status: "limit_exceeded",
    rowCount: PRODUCT_SALES_CSV_MAX_ROWS + 1,
    rowLimit: PRODUCT_SALES_CSV_MAX_ROWS,
  });
});

it("applies the same explicit row cap to product-group CSV", () => {
  const items = Array.from({ length: PRODUCT_SALES_CSV_MAX_ROWS + 1 }, (_, index) => ({
    productId: `product-${index}`,
    productTitle: `Product ${index}`,
    stockState: "tracked" as const,
    stockQuantity: 1,
    stockStatus: "in_stock" as const,
    currency: "USD",
    variationsSold: 1,
    itemsSold: 1,
    netSales: 100,
    orders: 1,
  }));
  const result = buildProductSalesCsvExport({
    groupBy: "product",
    report: { ...report, items },
    sortBy: "itemsSold",
    direction: "desc",
  });

  expect(result).toEqual({
    status: "limit_exceeded",
    rowCount: PRODUCT_SALES_CSV_MAX_ROWS + 1,
    rowLimit: PRODUCT_SALES_CSV_MAX_ROWS,
  });
});
