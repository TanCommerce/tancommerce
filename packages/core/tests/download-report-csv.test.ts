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
    "record_type,start_date,end_date,time_zone,date_basis,product_search,authorized_at_utc,store_date,product_title,product_id,variant_id,file_name,order_id,download_number",
    "report,2026-03-08,2026-03-08,America/New_York,download_authorization,,,,,,,,,",
    "download,2026-03-08,2026-03-08,America/New_York,download_authorization,,2026-03-09T03:59:59.999Z,2026-03-08,,product-guide,variant-guide,'=2+2,checkout-second,1",
    'download,2026-03-08,2026-03-08,America/New_York,download_authorization,,2026-03-08T07:00:00.000Z,2026-03-08,,product-guide,variant-guide,"Guide, ""final"".pdf",checkout-first,1',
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
  ).toEqual({ status: "limit_exceeded", rowCount: 5001, rowLimit: 5000 });
});
