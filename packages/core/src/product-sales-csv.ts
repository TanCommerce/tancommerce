import { csvRow } from "./csv-utils.ts";

export const PRODUCT_SALES_CSV_MAX_ROWS = 5000;

type ProductSalesCsvReport = {
  startDate: string;
  endDate: string;
  timeZone: string;
  dateBasis: "order_placement";
  refundAttribution: "original_order_placement";
  ordersIncluded: number;
  ordersMissingSalesSnapshot: number;
  ordersMissingRefundAllocation: number;
  complete: boolean;
  items: ReadonlyArray<{
    variantId: string;
    productId: string | null;
    productTitle: string;
    sku?: string | null;
    currency: string;
    itemsSold: number;
    netSales: number;
    orders: number;
  }>;
};

type ProductSalesCsvExport =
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
  "refund_attribution",
  "complete",
  "orders_included",
  "orders_missing_sales_snapshot",
  "orders_missing_refund_allocation",
  "search_filter",
  "product_id_filter",
  "category_ids_filter",
  "category_match",
  "sort_by",
  "direction",
  "variant_id",
  "product_id",
  "product_title",
  "sku",
  "currency",
  "items_sold",
  "net_sales_minor_units",
  "orders",
];

/** Serialize a bounded, deterministic product-sales report without order or shopper identifiers. */
export function buildProductSalesCsvExport(input: {
  report: ProductSalesCsvReport;
  search?: string;
  productId?: string;
  categoryIds?: ReadonlyArray<string>;
  categoryMatch?: "all" | "any";
  sortBy: "product" | "sku" | "itemsSold" | "netSales" | "orders";
  direction: "asc" | "desc";
}): ProductSalesCsvExport {
  if (input.report.items.length > PRODUCT_SALES_CSV_MAX_ROWS) {
    return {
      status: "limit_exceeded",
      rowCount: input.report.items.length,
      rowLimit: PRODUCT_SALES_CSV_MAX_ROWS,
    };
  }

  const lines = [
    csvRow(headers),
    csvRow([
      "report",
      input.report.startDate,
      input.report.endDate,
      input.report.timeZone,
      input.report.dateBasis,
      input.report.refundAttribution,
      input.report.complete,
      input.report.ordersIncluded,
      input.report.ordersMissingSalesSnapshot,
      input.report.ordersMissingRefundAllocation,
      input.search,
      input.productId,
      input.categoryIds ? JSON.stringify(input.categoryIds) : undefined,
      input.categoryIds?.length ? (input.categoryMatch ?? "all") : undefined,
      input.sortBy,
      input.direction,
      ...Array.from({ length: headers.length - 16 }, () => null),
    ]),
    ...input.report.items.map((item) =>
      csvRow([
        "product",
        input.report.startDate,
        input.report.endDate,
        input.report.timeZone,
        input.report.dateBasis,
        input.report.refundAttribution,
        input.report.complete,
        input.report.ordersIncluded,
        input.report.ordersMissingSalesSnapshot,
        input.report.ordersMissingRefundAllocation,
        input.search,
        input.productId,
        input.categoryIds ? JSON.stringify(input.categoryIds) : undefined,
        input.categoryIds?.length ? (input.categoryMatch ?? "all") : undefined,
        input.sortBy,
        input.direction,
        item.variantId,
        item.productId,
        item.productTitle,
        item.sku,
        item.currency,
        item.itemsSold,
        item.netSales,
        item.orders,
      ]),
    ),
  ];

  return {
    status: "ready",
    csv: `${lines.join("\r\n")}\r\n`,
    fileName: `tancommerce-product-sales-${input.report.startDate}-${input.report.endDate}.csv`,
    rowCount: input.report.items.length,
    complete: input.report.complete,
    ordersIncluded: input.report.ordersIncluded,
    ordersMissingSalesSnapshot: input.report.ordersMissingSalesSnapshot,
    ordersMissingRefundAllocation: input.report.ordersMissingRefundAllocation,
  };
}
