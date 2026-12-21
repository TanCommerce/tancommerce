import { csvRow } from "./csv-utils.ts";

export const CATEGORY_SALES_CSV_MAX_ROWS = 5000;

type CategorySalesCsvReport = {
  startDate: string;
  endDate: string;
  timeZone: string;
  dateBasis: "order_placement";
  ordersIncluded: number;
  ordersMissingSalesSnapshot: number;
  ordersMissingRefundAllocation: number;
  complete: boolean;
  totalsByCurrency: ReadonlyArray<{
    currency: string;
    itemsSold: number;
    netSales: number;
    orders: number;
  }>;
  items: ReadonlyArray<{
    categoryId: string;
    categoryName: string;
    currency: string;
    products: number;
    itemsSold: number;
    netSales: number;
    orders: number;
  }>;
};

type CategorySalesCsvExport =
  | {
      status: "ready";
      csv: string;
      fileName: string;
      rowCount: number;
      complete: boolean;
      ordersIncluded: number;
      ordersMissingSalesSnapshot: number;
      ordersMissingRefundAllocation: number;
    }
  | {
      status: "limit_exceeded";
      rowCount: number;
      rowLimit: number;
    };

const headers = [
  "record_type",
  "start_date",
  "end_date",
  "time_zone",
  "date_basis",
  "complete",
  "orders_included",
  "orders_missing_sales_snapshot",
  "orders_missing_refund_allocation",
  "search_filter",
  "category_filter",
  "sort_by",
  "direction",
  "category_id",
  "category_name",
  "currency",
  "products",
  "items_sold",
  "net_sales_minor_units",
  "orders",
];

/** Serialize all matching category rows and whole-store totals without order or shopper identifiers. */
export function buildCategorySalesCsvExport(input: {
  report: CategorySalesCsvReport;
  search?: string;
  categoryId?: string;
  sortBy: "category" | "products" | "itemsSold" | "netSales" | "orders";
  direction: "asc" | "desc";
}): CategorySalesCsvExport {
  if (input.report.items.length > CATEGORY_SALES_CSV_MAX_ROWS) {
    return {
      status: "limit_exceeded",
      rowCount: input.report.items.length,
      rowLimit: CATEGORY_SALES_CSV_MAX_ROWS,
    };
  }

  const reportFields = [
    input.report.startDate,
    input.report.endDate,
    input.report.timeZone,
    input.report.dateBasis,
    input.report.complete,
    input.report.ordersIncluded,
    input.report.ordersMissingSalesSnapshot,
    input.report.ordersMissingRefundAllocation,
    input.search,
    input.categoryId,
    input.sortBy,
    input.direction,
  ] as const;
  const lines = [
    csvRow(headers),
    csvRow(["report", ...reportFields, ...Array.from({ length: headers.length - 13 }, () => null)]),
    ...input.report.totalsByCurrency.map((total) =>
      csvRow([
        "store_total",
        ...reportFields,
        null,
        null,
        total.currency,
        null,
        total.itemsSold,
        total.netSales,
        total.orders,
      ]),
    ),
    ...input.report.items.map((item) =>
      csvRow([
        "category",
        ...reportFields,
        item.categoryId,
        item.categoryName,
        item.currency,
        item.products,
        item.itemsSold,
        item.netSales,
        item.orders,
      ]),
    ),
  ];

  return {
    status: "ready",
    csv: `${lines.join("\r\n")}\r\n`,
    fileName: `tancommerce-category-sales-${input.report.startDate}-${input.report.endDate}.csv`,
    rowCount: input.report.items.length,
    complete: input.report.complete,
    ordersIncluded: input.report.ordersIncluded,
    ordersMissingSalesSnapshot: input.report.ordersMissingSalesSnapshot,
    ordersMissingRefundAllocation: input.report.ordersMissingRefundAllocation,
  };
}
