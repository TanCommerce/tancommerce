import { expect, it } from "vite-plus/test";
import { buildDownloadReportCsvExport } from "../src/download-report.ts";

const event = (
  eventId: string,
  authorizedAt: string,
  fileName = "Guide.pdf",
  productTitle?: string,
) => ({
  eventId,
  orderId: `checkout-${eventId}`,
  productId: "product-guide",
  ...(productTitle ? { productTitle } : null),
  variantId: "variant-guide",
  fileName,
  downloadNumber: 1,
  authorizedAt,
});

it("exports the complete filtered date range with safe, deterministic store-local rows", () => {
  const exported = buildDownloadReportCsvExport({
    startDate: "2026-03-08",
    endDate: "2026-03-08",
    timeZone: "America/New_York",
    events: [
      event("early", "2026-03-08T04:59:59.999Z", "Outside date"),
      event("first", "2026-03-08T07:00:00.000Z", 'Guide, "final".pdf'),
      event("second", "2026-03-09T03:59:59.999Z", "=2+2"),
    ],
  });

  expect(exported).toMatchObject({
    status: "ready",
    fileName: "tancommerce-downloads-2026-03-08-2026-03-08.csv",
    rowCount: 2,
    timeZone: "America/New_York",
  });
  if (exported.status !== "ready") {
    throw new Error("Expected the bounded report to fit the CSV row limit.");
  }
  expect(exported.csv.split("\r\n")).toEqual([
    "record_type,start_date,end_date,time_zone,date_basis,product_search,order_id_filter,filter_match,sort_by,sort_direction,authorized_at_utc,store_date,product_title,product_id,variant_id,file_name,order_id,download_number,order_number_filter,customer_email_filter",
    "report,2026-03-08,2026-03-08,America/New_York,download_authorization,,,all,date,desc,,,,,,,,,,",
    "download,2026-03-08,2026-03-08,America/New_York,download_authorization,,,all,date,desc,2026-03-09T03:59:59.999Z,2026-03-08,,product-guide,variant-guide,'=2+2,checkout-second,1,,",
    'download,2026-03-08,2026-03-08,America/New_York,download_authorization,,,all,date,desc,2026-03-08T07:00:00.000Z,2026-03-08,,product-guide,variant-guide,"Guide, ""final"".pdf",checkout-first,1,,',
    "",
  ]);
  expect(exported.csv).not.toContain("eventId");
  expect(exported.csv).not.toContain("assetId");
});

it("exports only matching product titles and records the applied search", () => {
  const exported = buildDownloadReportCsvExport({
    startDate: "2026-03-08",
    endDate: "2026-03-08",
    timeZone: "UTC",
    productSearch: "  manual ",
    events: [
      event("matching", "2026-03-08T12:00:00.000Z", "Guide.pdf", "Owner Manual"),
      event("other", "2026-03-08T13:00:00.000Z", "Other.pdf", "Product Guide"),
    ],
  });

  expect(exported).toMatchObject({ status: "ready", rowCount: 1, productSearch: "manual" });
  if (exported.status !== "ready") {
    throw new Error("Expected the filtered report to fit the CSV row limit.");
  }
  expect(exported.csv).toContain("report,2026-03-08,2026-03-08,UTC,download_authorization,manual,");
  expect(exported.csv).toContain("Owner Manual,product-guide");
  expect(exported.csv).not.toContain("Other.pdf");
});

it("exports only the exact order and product-title intersection with filter metadata", () => {
  const exported = buildDownloadReportCsvExport({
    startDate: "2026-03-08",
    endDate: "2026-03-08",
    timeZone: "UTC",
    orderId: "checkout-selected",
    productSearch: "manual",
    events: [
      {
        ...event("selected", "2026-03-08T12:00:00.000Z", "Guide.pdf", "Owner Manual"),
        orderId: "checkout-selected",
      },
      {
        ...event("different-order", "2026-03-08T13:00:00.000Z", "Other.pdf", "Owner Manual"),
        orderId: "checkout-other",
      },
      {
        ...event("different-product", "2026-03-08T14:00:00.000Z", "Setup.pdf", "Setup Guide"),
        orderId: "checkout-selected",
      },
    ],
  });

  expect(exported).toMatchObject({
    status: "ready",
    rowCount: 1,
    orderId: "checkout-selected",
    productSearch: "manual",
  });
  if (exported.status !== "ready") {
    throw new Error("Expected the filtered report to fit the CSV row limit.");
  }
  expect(exported.csv).toContain(
    "record_type,start_date,end_date,time_zone,date_basis,product_search,order_id_filter,filter_match,sort_by,sort_direction",
  );
  expect(exported.csv).toContain(
    "report,2026-03-08,2026-03-08,UTC,download_authorization,manual,checkout-selected,all,date,desc",
  );
  expect(exported.csv).toContain(
    "Owner Manual,product-guide,variant-guide,Guide.pdf,checkout-selected,1",
  );
  expect(exported.csv).not.toContain("Other.pdf");
  expect(exported.csv).not.toContain("Setup.pdf");
});

it("exports the union of order and product filters when any matching is selected", () => {
  const exported = buildDownloadReportCsvExport({
    startDate: "2026-03-08",
    endDate: "2026-03-08",
    timeZone: "UTC",
    orderId: "checkout-selected",
    productSearch: "manual",
    filterMatch: "any",
    events: [
      {
        ...event("both", "2026-03-08T12:00:00.000Z", "Both.pdf", "Owner Manual"),
        orderId: "checkout-selected",
      },
      {
        ...event("order-only", "2026-03-08T13:00:00.000Z", "Order.pdf", "Product Guide"),
        orderId: "checkout-selected",
      },
      {
        ...event("product-only", "2026-03-08T14:00:00.000Z", "Product.pdf", "Setup Manual"),
        orderId: "checkout-other",
      },
      {
        ...event("neither", "2026-03-08T15:00:00.000Z", "Neither.pdf", "Product Guide"),
        orderId: "checkout-other",
      },
    ],
  });

  expect(exported).toMatchObject({ status: "ready", rowCount: 3, filterMatch: "any" });
  if (exported.status !== "ready") {
    throw new Error("Expected the filtered report to fit the CSV row limit.");
  }
  expect(exported.csv).toContain("checkout-selected,any,date,desc");
  expect(exported.csv).toContain("Both.pdf");
  expect(exported.csv).toContain("Order.pdf");
  expect(exported.csv).toContain("Product.pdf");
  expect(exported.csv).not.toContain("Neither.pdf");
});

it("exports exact display order-number filters and applies them in all or any mode", () => {
  const exported = buildDownloadReportCsvExport({
    startDate: "2026-03-08",
    endDate: "2026-03-08",
    timeZone: "UTC",
    orderId: "checkout-selected",
    orderNumber: " tc-100 ",
    filterMatch: "any",
    events: [
      {
        ...event("matching-id", "2026-03-08T12:00:00.000Z", "Id.pdf"),
        orderId: "checkout-selected",
        orderNumber: "TC-200",
      },
      {
        ...event("matching-number", "2026-03-08T13:00:00.000Z", "Number.pdf"),
        orderId: "checkout-other",
        orderNumber: "TC-100",
      },
      {
        ...event("neither", "2026-03-08T14:00:00.000Z", "Neither.pdf"),
        orderId: "checkout-other",
        orderNumber: "TC-300",
      },
    ],
  });

  expect(exported).toMatchObject({
    status: "ready",
    rowCount: 2,
    orderId: "checkout-selected",
    orderNumber: "tc-100",
    filterMatch: "any",
  });
  if (exported.status !== "ready") {
    throw new Error("Expected the filtered report to fit the CSV row limit.");
  }
  expect(exported.csv).toContain("order_number_filter");
  expect(exported.csv).toContain("checkout-selected,1,tc-100");
  expect(exported.csv).toContain("checkout-other,1,tc-100");
  expect(exported.csv).not.toContain("Neither.pdf");
});

it("exports customer email search metadata without adding customer emails to event rows", () => {
  const exported = buildDownloadReportCsvExport({
    startDate: "2026-03-08",
    endDate: "2026-03-08",
    timeZone: "UTC",
    customerEmailSearch: " BUYER+ ",
    events: [
      {
        ...event("matching-customer", "2026-03-08T12:00:00.000Z", "Buyer.pdf"),
        customerEmail: "Buyer+one@example.test",
      },
      {
        ...event("other-customer", "2026-03-08T13:00:00.000Z", "Other.pdf"),
        customerEmail: "other@example.test",
      },
    ],
  });

  expect(exported).toMatchObject({
    status: "ready",
    rowCount: 1,
    customerEmailSearch: "BUYER+",
  });
  if (exported.status !== "ready") {
    throw new Error("Expected the filtered report to fit the CSV row limit.");
  }
  expect(exported.csv).toContain("customer_email_filter");
  expect(exported.csv).toContain("BUYER+");
  expect(exported.csv).toContain("Buyer.pdf");
  expect(exported.csv).not.toContain("Buyer+one@example.test");
  expect(exported.csv).not.toContain("Other.pdf");
});

it("exports product-title sorting in the selected direction and records sort metadata", () => {
  const exported = buildDownloadReportCsvExport({
    startDate: "2026-03-08",
    endDate: "2026-03-08",
    timeZone: "UTC",
    sortBy: "productTitle",
    direction: "asc",
    events: [
      event("zulu", "2026-03-08T12:00:00.000Z", "Zulu file", "Zulu"),
      event("alpha", "2026-03-08T13:00:00.000Z", "Alpha file", "Alpha"),
    ],
  });

  expect(exported).toMatchObject({ status: "ready", sortBy: "productTitle", direction: "asc" });
  if (exported.status !== "ready") {
    throw new Error("Expected the sorted report to fit the CSV row limit.");
  }
  const rows = exported.csv.split("\r\n");
  expect(rows[0]).toContain("sort_by,sort_direction");
  expect(rows[1]).toContain("product_title,asc");
  expect(rows[2]).toContain("Alpha,product-guide");
  expect(rows[3]).toContain("Zulu,product-guide");
});

it("rejects malformed date ranges and duplicate event IDs", () => {
  const input = {
    startDate: "2026-03-08",
    endDate: "2026-03-08",
    timeZone: "UTC",
    events: [] as Array<ReturnType<typeof event>>,
  };

  expect(() => buildDownloadReportCsvExport({ ...input, endDate: "2026-03-07" })).toThrow(
    "date range is invalid",
  );
  expect(() => buildDownloadReportCsvExport({ ...input, timeZone: "Invalid/Zone" })).toThrow(
    "date range is invalid",
  );
  expect(() => buildDownloadReportCsvExport({ ...input, productSearch: "  " })).toThrow(
    "product search is invalid",
  );
  expect(() => buildDownloadReportCsvExport({ ...input, orderId: "   " })).toThrow(
    "order ID is invalid",
  );
  expect(() => buildDownloadReportCsvExport({ ...input, orderNumber: "   " })).toThrow(
    "order number is invalid",
  );
  expect(() => buildDownloadReportCsvExport({ ...input, customerEmailSearch: "   " })).toThrow(
    "customer email search is invalid",
  );
  expect(() =>
    buildDownloadReportCsvExport({ ...input, customerEmailSearch: "x".repeat(255) }),
  ).toThrow("customer email search is invalid");
  expect(() =>
    buildDownloadReportCsvExport({
      ...input,
      events: [
        event("duplicate", "2026-03-08T12:00:00.000Z"),
        event("duplicate", "2026-03-08T13:00:00.000Z"),
      ],
    }),
  ).toThrow("duplicate event");
});

it("returns an explicit no-partial-file outcome when the report exceeds the row cap", () => {
  const events = Array.from({ length: 5001 }, (_, index) =>
    event(`event-${String(index).padStart(4, "0")}`, "2026-03-08T12:00:00.000Z"),
  );

  expect(
    buildDownloadReportCsvExport({
      startDate: "2026-03-08",
      endDate: "2026-03-08",
      timeZone: "UTC",
      events,
    }),
  ).toEqual({
    status: "limit_exceeded",
    rowCount: 5001,
    rowLimit: 5000,
    filterMatch: "all",
    sortBy: "date",
    direction: "desc",
  });
});
