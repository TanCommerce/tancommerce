import { useState } from "react";
import { adminPath, hasPermission } from "@tanstack/cms-core";
import { AdminShell } from "@tanstack/cms-ui-react/primitives";
import { createFileRoute } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";
import { AdminDataTable } from "../admin-data-table.tsx";
import { cmsCheckoutRequest } from "../checkout-host.ts";
import { privateHeaders } from "../checkout-client.ts";
import { DownloadReportChart } from "../download-report-chart-view.tsx";
import "../admin-commerce.css";

const searchSchema = z.object({
  startDate: z.iso.date().optional(),
  endDate: z.iso.date().optional(),
  orderId: z.string().trim().min(1).max(256).optional(),
  orderNumber: z.string().trim().min(1).max(256).optional(),
  customerEmailSearch: z.string().trim().min(1).max(254).optional(),
  productSearch: z.string().trim().min(1).max(100).optional(),
  filterMatch: z.enum(["all", "any"]).optional(),
  sortBy: z.enum(["date", "productTitle"]).optional(),
  direction: z.enum(["asc", "desc"]).optional(),
  exportJob: z.uuid().optional(),
  cursor: z
    .string()
    .regex(/^(0|[1-9]\d{0,14})$/)
    .optional(),
});
const downloadReportItemSchema = z.object({
  eventId: z.string().min(1),
  orderId: z.string().min(1),
  productId: z.string().min(1),
  productTitle: z.string().min(1).optional(),
  variantId: z.string().min(1),
  fileName: z.string().min(1),
  downloadNumber: z.int().positive(),
  authorizedAt: z.iso.datetime(),
});
const downloadReportSchema = z.object({
  startDate: z.iso.date(),
  endDate: z.iso.date(),
  orderId: z.string().min(1).max(256).optional(),
  orderNumber: z.string().min(1).max(256).optional(),
  customerEmailSearch: z.string().min(1).max(254).optional(),
  productSearch: z.string().optional(),
  filterMatch: z.enum(["all", "any"]),
  sortBy: z.enum(["date", "productTitle"]),
  direction: z.enum(["asc", "desc"]),
  timeZone: z.string().min(1),
  dateBasis: z.literal("download_authorization"),
  downloadAuthorizations: z.int().nonnegative(),
  byDate: z.array(z.object({ date: z.iso.date(), downloadAuthorizations: z.int().nonnegative() })),
  byHour: z
    .array(
      z.object({ hour: z.int().min(0).max(23), downloadAuthorizations: z.int().nonnegative() }),
    )
    .optional(),
  items: z.array(downloadReportItemSchema),
  nextCursor: z.string().nullable(),
});
type DownloadReport = z.infer<typeof downloadReportSchema>;
const downloadReportCsvExportSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("ready"),
    csv: z.string(),
    fileName: z.string().min(1),
    rowCount: z.int().nonnegative(),
    timeZone: z.string().min(1),
    orderId: z.string().min(1).max(256).optional(),
    orderNumber: z.string().min(1).max(256).optional(),
    customerEmailSearch: z.string().min(1).max(254).optional(),
    filterMatch: z.enum(["all", "any"]),
    sortBy: z.enum(["date", "productTitle"]),
    direction: z.enum(["asc", "desc"]),
  }),
  z.object({
    status: z.literal("limit_exceeded"),
    rowCount: z.int().positive(),
    rowLimit: z.int().positive(),
    orderId: z.string().min(1).max(256).optional(),
    orderNumber: z.string().min(1).max(256).optional(),
    customerEmailSearch: z.string().min(1).max(254).optional(),
    filterMatch: z.enum(["all", "any"]),
    sortBy: z.enum(["date", "productTitle"]),
    direction: z.enum(["asc", "desc"]),
  }),
]);
const downloadReportCsvExportJobStatusSchema = z.object({
  status: z.enum(["queued", "processing", "ready", "failed", "expired"]),
  mailStatus: z.enum(["pending", "sending", "sent", "failed"]),
  fileName: z.string().min(1).optional(),
  rowCount: z.int().nonnegative().optional(),
  expiresAt: z.int().nonnegative().optional(),
  failureCode: z.enum(["row_limit", "authorization_revoked", "processing", "email"]).optional(),
});
const downloadReportCsvExportJobRequestSchema = z.object({
  status: z.enum(["queued", "processing", "ready", "failed", "expired"]),
  jobId: z.uuid(),
});
const downloadReportCsvExportJobDownloadSchema = z.object({
  status: z.literal("ready"),
  fileName: z.string().min(1),
  csv: z.string(),
});
type DownloadReportCsvExportJobStatus = z.infer<typeof downloadReportCsvExportJobStatusSchema>;
const downloadReportPageSize = 25;
const downloadReportCsvRowLimit = 5000;

function downloadCsv(fileName: string, csv: string) {
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

function downloadReportCsvExportStatusMessage(
  status: DownloadReportCsvExportJobStatus | null,
  unavailable: boolean,
) {
  if (unavailable) {
    return "The downloads CSV job is unavailable for this staff account.";
  }
  if (!status) {
    return "Refresh the downloads CSV job status.";
  }
  if (status.status === "queued") {
    return "The downloads CSV is queued for background processing.";
  }
  if (status.status === "processing") {
    return "The downloads CSV is being prepared.";
  }
  if (status.status === "ready") {
    return status.mailStatus === "failed"
      ? "The downloads CSV is ready, but email delivery failed. You can download it here."
      : "The downloads CSV is ready to download.";
  }
  if (status.status === "expired") {
    return "The downloads CSV link has expired. Request a new export.";
  }
  if (status.failureCode === "row_limit") {
    return `The report exceeds the ${downloadReportCsvRowLimit}-event CSV limit. Narrow the date range and request a new export.`;
  }
  if (status.failureCode === "authorization_revoked") {
    return "Staff access was revoked before the downloads CSV could be prepared.";
  }
  return "The downloads CSV could not be prepared. Check the report and retry.";
}

async function loadDownloadReport(request: Request, search: z.infer<typeof searchSchema>) {
  let exportJobStatus: DownloadReportCsvExportJobStatus | null = null;
  let exportJobUnavailable = false;
  if (search.exportJob) {
    try {
      const response = await cmsCheckoutRequest(
        request,
        "tancommerceGetDownloadReportCsvExportJob",
        { jobId: search.exportJob },
      );
      const body: unknown = response.ok ? await response.json() : null;
      const parsed = z.object({ result: downloadReportCsvExportJobStatusSchema }).safeParse(body);
      exportJobStatus = parsed.success ? parsed.data.result : null;
      exportJobUnavailable = !parsed.success;
    } catch {
      exportJobUnavailable = true;
    }
  }

  let report: DownloadReport | null = null;
  let reportUnavailable =
    Boolean(search.startDate || search.endDate) && !(search.startDate && search.endDate);
  if (search.startDate && search.endDate) {
    try {
      const response = await cmsCheckoutRequest(request, "tancommerceGetDownloadReport", {
        startDate: search.startDate,
        endDate: search.endDate,
        ...(search.orderId ? { orderId: search.orderId } : null),
        ...(search.orderNumber ? { orderNumber: search.orderNumber } : null),
        ...(search.customerEmailSearch
          ? { customerEmailSearch: search.customerEmailSearch }
          : null),
        ...(search.productSearch ? { productSearch: search.productSearch } : null),
        ...(search.filterMatch ? { filterMatch: search.filterMatch } : null),
        ...(search.sortBy ? { sortBy: search.sortBy } : null),
        ...(search.direction ? { direction: search.direction } : null),
        ...(search.cursor ? { cursor: search.cursor } : null),
        limit: downloadReportPageSize,
      });
      const body: unknown = response.ok ? await response.json() : null;
      const parsed = z.object({ result: downloadReportSchema }).safeParse(body);
      report = parsed.success ? parsed.data.result : null;
      reportUnavailable = !parsed.success;
    } catch {
      reportUnavailable = true;
    }
  }
  return { report, reportUnavailable, exportJobStatus, exportJobUnavailable };
}

const load = createServerFn({ method: "GET" })
  .validator(searchSchema)
  .handler(async ({ data }) => loadDownloadReport(getRequest(), data));

export const Route = createFileRoute("/admin/download-report")({
  validateSearch: searchSchema,
  loader: ({ deps }) => load({ data: deps }),
  headers: () => privateHeaders,
  head: () => ({ meta: [{ title: "Downloads report · Admin" }] }),
  component: DownloadReportScreen,
});

function formatAuthorizedAt(value: string, timeZone: string) {
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone,
  }).format(new Date(value));
}

function pageHref(
  startDate: string,
  endDate: string,
  orderId?: string,
  productSearch?: string,
  sortBy?: "date" | "productTitle",
  direction?: "asc" | "desc",
  cursor?: string,
  filterMatch?: "all" | "any",
  orderNumber?: string,
  customerEmailSearch?: string,
) {
  const params = new URLSearchParams({ startDate, endDate });
  if (orderId) {
    params.set("orderId", orderId);
  }
  if (productSearch) {
    params.set("productSearch", productSearch);
  }
  if (orderNumber) {
    params.set("orderNumber", orderNumber);
  }
  if (customerEmailSearch) {
    params.set("customerEmailSearch", customerEmailSearch);
  }
  if (filterMatch && filterMatch !== "all") {
    params.set("filterMatch", filterMatch);
  }
  if (sortBy) {
    params.set("sortBy", sortBy);
  }
  if (direction) {
    params.set("direction", direction);
  }
  if (cursor) {
    params.set("cursor", cursor);
  }
  return `${adminPath("/download-report")}?${params.toString()}`;
}

function productSalesReportHref(report: DownloadReport, productId: string) {
  const params = new URLSearchParams({
    startDate: report.startDate,
    endDate: report.endDate,
    productId,
  });
  return `${adminPath("/product-sales-report")}?${params.toString()}`;
}

function orderDetailHref(report: DownloadReport, orderId: string) {
  const params = new URLSearchParams({
    orderId,
    reportStartDate: report.startDate,
    reportEndDate: report.endDate,
  });
  return `${adminPath("/orders")}?${params.toString()}`;
}

function DownloadReportScreen() {
  const result = Route.useLoaderData();
  const search = Route.useSearch();
  const { session } = Route.useRouteContext();
  const canRead =
    (session.isAdmin || session.role === "editor") &&
    !session.agent &&
    !session.scope?.apiKeyId &&
    !session.scope?.collections &&
    hasPermission(session, "content.read");
  const report: DownloadReport | null = result.report;
  const [csvExportBusy, setCsvExportBusy] = useState(false);
  const [csvExportMessage, setCsvExportMessage] = useState("");
  const [csvExportRequestId, setCsvExportRequestId] = useState<string | null>(null);
  const [csvExportJobId, setCsvExportJobId] = useState<string | null>(search.exportJob ?? null);
  const [csvExportJobStatus, setCsvExportJobStatus] =
    useState<DownloadReportCsvExportJobStatus | null>(result.exportJobStatus ?? null);
  const [csvExportJobUnavailable, setCsvExportJobUnavailable] = useState(
    result.exportJobUnavailable ?? false,
  );
  const offset = Number(search.cursor ?? "0");
  const previousCursor =
    offset > 0 ? String(Math.max(0, offset - downloadReportPageSize)) : undefined;

  async function exportDownloadReportCsv() {
    if (!report) {
      return;
    }
    setCsvExportBusy(true);
    setCsvExportMessage("Preparing downloads report CSV.");
    try {
      if (report.downloadAuthorizations > downloadReportCsvRowLimit) {
        setCsvExportMessage(
          `The date range contains ${report.downloadAuthorizations} matching events. Narrow the range to export at most ${downloadReportCsvRowLimit} rows.`,
        );
        return;
      }
      const exportInput = {
        startDate: report.startDate,
        endDate: report.endDate,
        ...(report.orderId ? { orderId: report.orderId } : null),
        ...(report.orderNumber ? { orderNumber: report.orderNumber } : null),
        ...(report.customerEmailSearch
          ? { customerEmailSearch: report.customerEmailSearch }
          : null),
        ...(report.productSearch ? { productSearch: report.productSearch } : null),
        filterMatch: report.filterMatch,
        sortBy: report.sortBy,
        direction: report.direction,
      };
      if (report.downloadAuthorizations > downloadReportPageSize) {
        const requestId = csvExportRequestId ?? window.crypto.randomUUID();
        setCsvExportRequestId(requestId);
        const requestUrl = new URL(
          "/api/cms/v1/ops/tancommerceRequestDownloadReportCsvExport",
          window.location.origin,
        );
        const response = await fetch(requestUrl, {
          method: "POST",
          headers: { accept: "application/json", "content-type": "application/json" },
          body: JSON.stringify({ ...exportInput, requestId }),
          cache: "no-store",
          credentials: "same-origin",
        });
        const body: unknown = response.ok ? await response.json().catch(() => null) : null;
        const parsed = z
          .object({ result: downloadReportCsvExportJobRequestSchema })
          .safeParse(body);
        if (!response.ok || !parsed.success) {
          throw new Error("Background downloads CSV delivery is unavailable.");
        }
        const jobId = parsed.data.result.jobId;
        const url = new URL(window.location.href);
        url.searchParams.set("exportJob", jobId);
        window.history.replaceState(null, "", url);
        setCsvExportRequestId(null);
        setCsvExportJobId(jobId);
        setCsvExportJobUnavailable(false);
        setCsvExportJobStatus({ status: parsed.data.result.status, mailStatus: "pending" });
        setCsvExportMessage(
          "Multi-page downloads CSV is queued. The requesting staff account will receive an authenticated link by email when it is ready.",
        );
        return;
      }
      const url = new URL(
        "/api/cms/v1/ops/tancommerceExportDownloadReportCsv",
        window.location.origin,
      );
      url.searchParams.set("input", JSON.stringify(exportInput));
      const response = await fetch(url, {
        headers: { accept: "application/json" },
        cache: "no-store",
        credentials: "same-origin",
      });
      const body: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error("Downloads report CSV export failed.");
      }
      const parsed = z.object({ result: downloadReportCsvExportSchema }).safeParse(body);
      if (!parsed.success) {
        throw new Error("Downloads report CSV response was invalid.");
      }
      const exported = parsed.data.result;
      if (exported.status === "limit_exceeded") {
        setCsvExportMessage(
          `The date range contains ${exported.rowCount} matching events. Narrow the range to export at most ${exported.rowLimit} rows.`,
        );
        return;
      }
      downloadCsv(exported.fileName, exported.csv);
      setCsvExportMessage(
        `Downloaded ${exported.rowCount} recorded download authorization${exported.rowCount === 1 ? "" : "s"}.`,
      );
    } catch {
      setCsvExportMessage(
        report.downloadAuthorizations > downloadReportPageSize
          ? "Multi-page downloads CSV delivery is not configured. The host needs a current staff identity resolver, a secure app origin, a mail adapter, and a running CMS scheduler."
          : "Downloads report CSV export is unavailable. Check staff access and retry.",
      );
    } finally {
      setCsvExportBusy(false);
    }
  }

  async function refreshDownloadReportCsvExportJob() {
    const jobId = csvExportJobId;
    if (!jobId) {
      return;
    }
    setCsvExportBusy(true);
    try {
      const url = new URL(
        "/api/cms/v1/ops/tancommerceGetDownloadReportCsvExportJob",
        window.location.origin,
      );
      url.searchParams.set("input", JSON.stringify({ jobId }));
      const response = await fetch(url, {
        headers: { accept: "application/json" },
        cache: "no-store",
        credentials: "same-origin",
      });
      const body: unknown = response.ok ? await response.json().catch(() => null) : null;
      const parsed = z.object({ result: downloadReportCsvExportJobStatusSchema }).safeParse(body);
      setCsvExportJobStatus(parsed.success ? parsed.data.result : null);
      setCsvExportJobUnavailable(!parsed.success);
    } catch {
      setCsvExportJobStatus(null);
      setCsvExportJobUnavailable(true);
    } finally {
      setCsvExportBusy(false);
    }
  }

  async function downloadQueuedDownloadReportCsv() {
    const jobId = csvExportJobId;
    if (!jobId) {
      return;
    }
    setCsvExportBusy(true);
    try {
      const url = new URL(
        "/api/cms/v1/ops/tancommerceDownloadDownloadReportCsvExport",
        window.location.origin,
      );
      url.searchParams.set("input", JSON.stringify({ jobId }));
      const response = await fetch(url, {
        headers: { accept: "application/json" },
        cache: "no-store",
        credentials: "same-origin",
      });
      const body: unknown = response.ok ? await response.json().catch(() => null) : null;
      const parsed = z.object({ result: downloadReportCsvExportJobDownloadSchema }).safeParse(body);
      if (!parsed.success) {
        throw new Error("The downloads report CSV is unavailable.");
      }
      downloadCsv(parsed.data.result.fileName, parsed.data.result.csv);
      setCsvExportMessage("Downloaded the queued downloads report CSV.");
    } catch {
      setCsvExportMessage("The downloads report CSV is unavailable. Refresh its status and retry.");
    } finally {
      setCsvExportBusy(false);
    }
  }

  const content = (
    <main className="cms-commerce-admin">
      <h1>Downloads report</h1>
      <p>
        Recorded private-file download authorizations by store-local date. A row records TanCommerce
        authorizing a private file after the host resolved its bytes. It cannot confirm that a
        shopper received the complete response.
      </p>
      <form method="get" action={adminPath("/download-report")}>
        <label htmlFor="download-report-start-date">From date</label>
        <input
          id="download-report-start-date"
          type="date"
          name="startDate"
          required
          defaultValue={search.startDate}
        />
        <label htmlFor="download-report-end-date">Through date</label>
        <input
          id="download-report-end-date"
          type="date"
          name="endDate"
          required
          defaultValue={search.endDate}
        />
        <label htmlFor="download-report-product-search">Product title</label>
        <input
          id="download-report-product-search"
          type="search"
          name="productSearch"
          maxLength={100}
          defaultValue={search.productSearch}
        />
        <label htmlFor="download-report-order-id">Order ID</label>
        <input
          id="download-report-order-id"
          type="search"
          name="orderId"
          maxLength={256}
          defaultValue={search.orderId}
        />
        <label htmlFor="download-report-order-number">Order number</label>
        <input
          id="download-report-order-number"
          type="search"
          name="orderNumber"
          maxLength={256}
          defaultValue={search.orderNumber}
        />
        <label htmlFor="download-report-customer-email">Customer email contains</label>
        <input
          id="download-report-customer-email"
          type="search"
          name="customerEmailSearch"
          maxLength={254}
          autoComplete="off"
          defaultValue={search.customerEmailSearch}
        />
        <label htmlFor="download-report-filter-match">Match filters</label>
        <select
          id="download-report-filter-match"
          name="filterMatch"
          defaultValue={search.filterMatch ?? "all"}
        >
          <option value="all">All conditions</option>
          <option value="any">Any condition</option>
        </select>
        <p>
          When multiple filters are set, choose whether an event must match all or any condition.
        </p>
        <label htmlFor="download-report-sort-by">Sort by</label>
        <select id="download-report-sort-by" name="sortBy" defaultValue={search.sortBy ?? "date"}>
          <option value="date">Date</option>
          <option value="productTitle">Product title</option>
        </select>
        <label htmlFor="download-report-sort-direction">Sort direction</label>
        <select
          id="download-report-sort-direction"
          name="direction"
          defaultValue={search.direction ?? "desc"}
        >
          <option value="asc">Ascending</option>
          <option value="desc">Descending</option>
        </select>
        <button type="submit">Run downloads report</button>
      </form>
      {csvExportJobId ? (
        <section aria-label="Downloads report CSV export" role="region">
          <p role="status">
            {csvExportMessage ||
              downloadReportCsvExportStatusMessage(csvExportJobStatus, csvExportJobUnavailable)}
          </p>
          {csvExportJobStatus?.rowCount !== undefined ? (
            <p>{csvExportJobStatus.rowCount} recorded download authorizations.</p>
          ) : null}
          {(csvExportJobStatus?.status === "queued" ||
            csvExportJobStatus?.status === "processing" ||
            csvExportJobUnavailable) && (
            <button
              type="button"
              disabled={csvExportBusy}
              aria-busy={csvExportBusy}
              onClick={() => void refreshDownloadReportCsvExportJob()}
            >
              {csvExportBusy ? "Refreshing CSV status…" : "Refresh CSV status"}
            </button>
          )}
          {csvExportJobStatus?.status === "ready" ? (
            <button
              type="button"
              disabled={csvExportBusy}
              aria-busy={csvExportBusy}
              onClick={() => void downloadQueuedDownloadReportCsv()}
            >
              {csvExportBusy ? "Preparing CSV…" : "Download ready CSV"}
            </button>
          ) : null}
        </section>
      ) : null}
      {result.reportUnavailable ? (
        <p role="alert">
          Downloads report is unavailable for these dates. Check staff access and reload.
        </p>
      ) : report ? (
        <>
          <p>
            {report.downloadAuthorizations} recorded download authorizations from {report.startDate}{" "}
            to {report.endDate} ({report.timeZone}). Repeated authorizations count separately.
          </p>
          {report.orderId ||
          report.orderNumber ||
          report.customerEmailSearch ||
          report.productSearch ? (
            <p role="status">
              Active filters
              {report.orderId ? ` · Order ID ${report.orderId}` : ""}
              {report.orderNumber ? ` · Order number ${report.orderNumber}` : ""}
              {report.customerEmailSearch
                ? ` · Customer email contains ${report.customerEmailSearch}`
                : ""}
              {report.productSearch ? ` · Product title ${report.productSearch}` : ""}. Filters use
              {report.filterMatch === "any" ? " OR " : " AND "} matching.{" "}
              <a
                href={pageHref(
                  report.startDate,
                  report.endDate,
                  undefined,
                  undefined,
                  report.sortBy,
                  report.direction,
                  undefined,
                )}
              >
                Clear filters
              </a>
            </p>
          ) : null}
          <button
            type="button"
            disabled={csvExportBusy}
            aria-busy={csvExportBusy}
            onClick={() => void exportDownloadReportCsv()}
          >
            {csvExportBusy ? "Preparing CSV…" : "Download report CSV"}
          </button>
          {csvExportMessage && !csvExportJobId ? <p role="status">{csvExportMessage}</p> : null}
          <DownloadReportChart
            startDate={report.startDate}
            endDate={report.endDate}
            timeZone={report.timeZone}
            byDate={report.byDate}
            byHour={report.byHour}
          />
          <AdminDataTable
            caption="Private download authorizations by store-local date"
            rows={report.byDate}
            getRowId={(row) => row.date}
            columns={[
              { id: "date", label: "Date", render: (row) => row.date },
              {
                id: "downloads",
                label: "Download authorizations",
                render: (row) => String(row.downloadAuthorizations),
              },
            ]}
          />
          {report.byDate.length === 0 ? (
            <p role="status">No recorded download authorizations match these dates.</p>
          ) : null}
          <AdminDataTable
            caption="Recorded private download authorizations"
            rows={report.items}
            getRowId={(row) => row.eventId}
            columns={[
              {
                id: "product",
                label: "Product",
                render: (row) => (
                  <a href={productSalesReportHref(report, row.productId)}>
                    {row.productTitle ?? row.productId}
                  </a>
                ),
              },
              {
                id: "authorizedAt",
                label: "Date and time",
                render: (row) => formatAuthorizedAt(row.authorizedAt, report.timeZone),
              },
              { id: "fileName", label: "File", render: (row) => row.fileName },
              { id: "productId", label: "Product ID", render: (row) => row.productId },
              { id: "variantId", label: "Variant ID", render: (row) => row.variantId },
              {
                id: "orderId",
                label: "Order ID",
                render: (row) => <a href={orderDetailHref(report, row.orderId)}>{row.orderId}</a>,
              },
              {
                id: "downloadNumber",
                label: "Download number",
                render: (row) => String(row.downloadNumber),
              },
            ]}
          />
          {report.items.length === 0 ? (
            <p role="status">No event rows appear on this page.</p>
          ) : null}
          <nav aria-label="Downloads report pages">
            {previousCursor !== undefined ? (
              <a
                href={pageHref(
                  report.startDate,
                  report.endDate,
                  report.orderId,
                  report.productSearch,
                  report.sortBy,
                  report.direction,
                  previousCursor,
                  report.filterMatch,
                  report.orderNumber,
                  report.customerEmailSearch,
                )}
              >
                Previous page
              </a>
            ) : null}
            {report.nextCursor ? (
              <a
                href={pageHref(
                  report.startDate,
                  report.endDate,
                  report.orderId,
                  report.productSearch,
                  report.sortBy,
                  report.direction,
                  report.nextCursor,
                  report.filterMatch,
                  report.orderNumber,
                  report.customerEmailSearch,
                )}
              >
                Next page
              </a>
            ) : null}
          </nav>
          <p>
            TanCommerce does not currently reconstruct download history from before event tracking
            was introduced. Order numbers use exact case-insensitive matching. Customer email search
            uses a case-insensitive substring of the current stored order email. The full
            WooCommerce customer selector and IP-address filter, downloadable-file links and
            asynchronous CSV delivery are not included. CSV export is limited to 5,000 matching
            events per request.
          </p>
        </>
      ) : (
        <p role="status">Choose a date range to run the report.</p>
      )}
    </main>
  );

  return canRead ? <AdminShell>{content}</AdminShell> : content;
}
