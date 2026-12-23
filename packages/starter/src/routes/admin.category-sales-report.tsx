import { hasPermission } from "@tanstack/cms-core";
import { AdminShell } from "@tanstack/cms-ui-react/primitives";
import { createFileRoute } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { formatMoney } from "tancommerce/money";
import { useState } from "react";
import { z } from "zod";
import { AdminDataTable } from "../admin-data-table.tsx";
import { loadCategorySalesReport } from "../category-sales-report-loader.ts";
import type { CategorySalesReport } from "../category-sales-report-loader.ts";
import { buildCategorySalesSummaryMetrics } from "../sales-report-summary-metrics.ts";
import { CategorySalesReportChart } from "../category-sales-report-chart-view.tsx";
import { cmsCheckoutRequest } from "../checkout-host.ts";
import { privateHeaders } from "../checkout-client.ts";
import type { CategorySalesPeriodComparison } from "../sales-report-date-comparison.ts";
import { buildCategorySalesPeriodRows } from "../category-sales-report-period-comparison.ts";
import "../admin-commerce.css";

const reportSortFields = ["category", "products", "itemsSold", "netSales", "orders"] as const;
const categoryComparisonLimit = 20;
const categoryComparisonIdsSchema = z
  .array(z.string().trim().min(1).max(256))
  .min(1)
  .max(categoryComparisonLimit)
  .refine((ids) => new Set(ids).size === ids.length);

function parseCategoryComparisonIds(value?: string | ReadonlyArray<string>) {
  if (value === undefined || value === "") {
    return [];
  }
  if (Array.isArray(value)) {
    const result = categoryComparisonIdsSchema.safeParse(value);
    return result.success ? result.data : [];
  }
  if (typeof value !== "string") {
    return [];
  }
  if (value.trimStart().startsWith("[")) {
    try {
      const decoded: unknown = JSON.parse(value);
      const result = categoryComparisonIdsSchema.safeParse(decoded);
      return result.success ? result.data : [];
    } catch {
      return [];
    }
  }
  // A single checkbox value is encoded as a scalar by the browser and router.
  const single = categoryComparisonIdsSchema.safeParse([value]);
  return single.success ? single.data : [];
}

const searchSchema = z
  .object({
    startDate: z.iso.date().optional(),
    endDate: z.iso.date().optional(),
    datePreset: z
      .enum([
        "today",
        "yesterday",
        "week_to_date",
        "last_week",
        "month_to_date",
        "last_month",
        "quarter_to_date",
        "last_quarter",
        "year_to_date",
        "last_year",
      ])
      .optional(),
    compareTo: z.enum(["previous_period", "previous_year"]).optional(),
    q: z.string().trim().max(100).optional(),
    categoryId: z.string().min(1).max(256).optional(),
    compareIds: z
      .union([
        z.string().max(32_000),
        z.array(z.string().trim().min(1).max(256)).min(1).max(categoryComparisonLimit),
      ])
      .optional(),
    categorySearch: z.string().trim().min(1).max(100).optional(),
    categoryPickerCursor: z.string().min(1).max(1024).optional(),
    page: z.coerce.number().int().min(1).max(100_000).optional(),
    pageSize: z.enum(["10", "25", "50", "100"]).optional(),
    cursor: z
      .string()
      .regex(/^(0|[1-9]\d{0,14})$/)
      .optional(),
    sortBy: z.enum(reportSortFields).optional(),
    direction: z.enum(["asc", "desc"]).optional(),
    exportJob: z.uuid().optional(),
  })
  .superRefine(({ compareIds }, context) => {
    if (compareIds && parseCategoryComparisonIds(compareIds).length === 0) {
      context.addIssue({
        code: "custom",
        message: `Choose up to ${categoryComparisonLimit} distinct categories for comparison.`,
        path: ["compareIds"],
      });
    }
  });
type SortBy = (typeof reportSortFields)[number];
type Direction = "asc" | "desc";
const categorySalesCsvExportSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("ready"),
    csv: z.string(),
    fileName: z.string().min(1),
    rowCount: z.int().nonnegative(),
    complete: z.boolean(),
    ordersIncluded: z.int().nonnegative(),
    ordersMissingSalesSnapshot: z.int().nonnegative(),
    ordersMissingRefundAllocation: z.int().nonnegative(),
  }),
  z.object({
    status: z.literal("limit_exceeded"),
    rowCount: z.int().positive(),
    rowLimit: z.int().positive(),
  }),
]);
const categorySalesCsvExportJobStatusSchema = z.object({
  status: z.enum(["queued", "processing", "ready", "failed", "expired"]),
  fileName: z.string().min(1).optional(),
  rowCount: z.int().nonnegative().optional(),
  complete: z.boolean().optional(),
  expiresAt: z.int().positive().optional(),
  mailStatus: z.enum(["pending", "sending", "sent", "failed"]),
  failureCode: z.enum(["row_limit", "authorization_revoked", "processing", "email"]).optional(),
});
const categorySalesCsvExportJobRequestSchema = z.object({
  status: z.enum(["queued", "processing", "ready", "failed", "expired"]),
  jobId: z.uuid(),
});
const categorySalesCsvExportJobDownloadSchema = z.object({
  status: z.literal("ready"),
  fileName: z.string().min(1),
  csv: z.string(),
});
type CategorySalesCsvExportJobStatus = z.infer<typeof categorySalesCsvExportJobStatusSchema>;

function downloadCsv(fileName: string, csv: string) {
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

function buildPeriodComparisonRows(current: CategorySalesReport, previous: CategorySalesReport) {
  const currentByCurrency = new Map(
    current.totalsByCurrency.map((total) => [total.currency, total]),
  );
  const previousByCurrency = new Map(
    previous.totalsByCurrency.map((total) => [total.currency, total]),
  );
  const currencies = [
    ...new Set([...currentByCurrency.keys(), ...previousByCurrency.keys()]),
  ].sort();
  return currencies.map((currency) => {
    const currentTotal = currentByCurrency.get(currency);
    const previousTotal = previousByCurrency.get(currency);
    return {
      currency,
      currentItemsSold: currentTotal?.itemsSold ?? 0,
      previousItemsSold: previousTotal?.itemsSold ?? 0,
      currentNetSales: currentTotal?.netSales ?? 0,
      previousNetSales: previousTotal?.netSales ?? 0,
      currentOrders: currentTotal?.orders ?? 0,
      previousOrders: previousTotal?.orders ?? 0,
    };
  });
}

function formatCategorySalesMetricValue(value: number, currency?: string) {
  return currency
    ? formatMoney({ amount: value, currency })
    : new Intl.NumberFormat().format(value);
}

function formatCategorySalesMetricChange(ratio: number) {
  return new Intl.NumberFormat(undefined, {
    style: "percent",
    signDisplay: "exceptZero",
    maximumFractionDigits: 1,
  }).format(ratio);
}

const load = createServerFn({ method: "GET" })
  .validator(searchSchema)
  .handler(async ({ data }) => {
    const { compareIds, pageSize, exportJob, ...reportInput } = data;
    const limit = Number(pageSize ?? "25");
    const request = getRequest();
    const reportPromise = loadCategorySalesReport(request, {
      ...reportInput,
      limit,
      selectedCategoryIds: parseCategoryComparisonIds(compareIds),
      sortBy: reportInput.sortBy ?? "itemsSold",
    });
    const exportJobPromise = exportJob
      ? (async () => {
          try {
            const response = await cmsCheckoutRequest(
              request,
              "tancommerceGetCategorySalesReportCsvExportJob",
              { jobId: exportJob },
            );
            const body: unknown = response.ok ? await response.json().catch(() => null) : null;
            const parsed = z
              .object({ result: categorySalesCsvExportJobStatusSchema })
              .safeParse(body);
            return parsed.success ? parsed.data.result : null;
          } catch {
            return null;
          }
        })()
      : Promise.resolve(null);
    const [report, exportJobStatus] = await Promise.all([reportPromise, exportJobPromise]);
    return {
      ...report,
      exportJobStatus,
      exportJobUnavailable: Boolean(exportJob && !exportJobStatus),
    };
  });

function buildReportHref(input: {
  startDate?: string;
  endDate?: string;
  datePreset?: string;
  q?: string;
  categoryId?: string;
  cursor?: string;
  pageSize: string;
  comparisonCategoryIds?: ReadonlyArray<string>;
  compareTo?: CategorySalesPeriodComparison;
  sortBy: SortBy;
  direction: Direction;
}) {
  const params = new URLSearchParams({ sortBy: input.sortBy, direction: input.direction });
  if (input.startDate) {
    params.set("startDate", input.startDate);
  }
  if (input.endDate) {
    params.set("endDate", input.endDate);
  }
  if (input.datePreset) {
    params.set("datePreset", input.datePreset);
  }
  if (input.q) {
    params.set("q", input.q);
  }
  if (input.categoryId) {
    params.set("categoryId", input.categoryId);
  }
  if (input.cursor) {
    params.set("cursor", input.cursor);
  }
  params.set("pageSize", input.pageSize);
  if (input.comparisonCategoryIds?.length) {
    params.set("compareIds", JSON.stringify(input.comparisonCategoryIds));
  }
  if (input.compareTo) {
    params.set("compareTo", input.compareTo);
  }
  return `/admin/category-sales-report?${params}`;
}

export const Route = createFileRoute("/admin/category-sales-report")({
  validateSearch: searchSchema,
  loaderDeps: ({ search }) => search,
  loader: ({ deps }) => load({ data: { ...deps, sortBy: deps.sortBy ?? "itemsSold" } }),
  headers: () => privateHeaders,
  head: () => ({ meta: [{ title: "Category sales report · Admin" }] }),
  component: CategorySalesReportScreen,
});

function CategorySalesReportScreen() {
  const result = Route.useLoaderData();
  const search = Route.useSearch();
  const { session } = Route.useRouteContext();
  const [csvExportBusy, setCsvExportBusy] = useState(false);
  const [csvExportMessage, setCsvExportMessage] = useState("");
  const [csvExportRequestId, setCsvExportRequestId] = useState<string | null>(null);
  const [csvExportJobId, setCsvExportJobId] = useState<string | null>(search.exportJob ?? null);
  const [csvExportJobStatus, setCsvExportJobStatus] =
    useState<CategorySalesCsvExportJobStatus | null>(result.exportJobStatus ?? null);
  const [csvExportJobUnavailable, setCsvExportJobUnavailable] = useState(
    result.exportJobUnavailable ?? false,
  );
  const canRead =
    (session.isAdmin || session.role === "editor") &&
    !session.agent &&
    !session.scope?.apiKeyId &&
    !session.scope?.collections &&
    hasPermission(session, "content.read");
  const report: CategorySalesReport | null = result.report;
  const periodComparison = result.periodComparison;
  const summaryMetrics = report
    ? buildCategorySalesSummaryMetrics(
        report.totalsByCurrency,
        periodComparison?.report?.totalsByCurrency,
        Boolean(report.complete && periodComparison?.report?.complete),
      )
    : [];
  const periodComparisonRows =
    report && periodComparison?.report
      ? buildPeriodComparisonRows(report, periodComparison.report)
      : [];
  const query = search.q?.trim() || undefined;
  const comparisonCategoryIds = parseCategoryComparisonIds(search.compareIds);
  const categoryPicker = "categoryPicker" in result ? result.categoryPicker : null;
  const categoryPickerUnavailable =
    "categoryPickerUnavailable" in result && result.categoryPickerUnavailable;
  const periodComparisonCategoryIds =
    comparisonCategoryIds.length > 0
      ? comparisonCategoryIds
      : search.categoryId
        ? [search.categoryId]
        : [];
  const categoryPeriodComparisonRows =
    report && periodComparison?.report
      ? buildCategorySalesPeriodRows(
          periodComparisonCategoryIds.length > 0 ? report.comparisonItems : report.items,
          periodComparison.report.comparisonItems,
        )
      : [];
  const sortBy = search.sortBy ?? "itemsSold";
  const pageSize = Number(search.pageSize ?? "25");
  const pageOffset = search.page ? (search.page - 1) * pageSize : Number(search.cursor ?? "0");
  const currentPage = Math.floor(pageOffset / pageSize) + 1;
  const totalItems = report?.totalItems ?? report?.items.length ?? 0;
  const totalPages = Math.ceil(totalItems / pageSize);
  const currentPageOutOfRange = totalPages > 0 && currentPage > totalPages;
  const reportHref = (input: Omit<Parameters<typeof buildReportHref>[0], "datePreset">) =>
    buildReportHref({ ...input, datePreset: search.datePreset });

  async function exportCategorySalesCsv() {
    if (!report) {
      return;
    }
    setCsvExportBusy(true);
    setCsvExportMessage("Preparing category sales CSV.");
    try {
      const exportInput = {
        startDate: report.startDate,
        endDate: report.endDate,
        ...(query ? { search: query } : null),
        ...(search.categoryId ? { categoryId: search.categoryId } : null),
        sortBy,
        direction: search.direction ?? (sortBy === "category" ? "asc" : "desc"),
      };
      if (totalItems > pageSize) {
        const requestId = csvExportRequestId ?? window.crypto.randomUUID();
        setCsvExportRequestId(requestId);
        const requestUrl = new URL(
          "/api/cms/v1/ops/tancommerceRequestCategorySalesReportCsvExport",
          window.location.origin,
        );
        const response = await fetch(requestUrl, {
          method: "POST",
          headers: { accept: "application/json", "content-type": "application/json" },
          body: JSON.stringify({ ...exportInput, requestId }),
          cache: "no-store",
          credentials: "same-origin",
        });
        const body: unknown = await response.json().catch(() => null);
        const parsed = z.object({ result: categorySalesCsvExportJobRequestSchema }).safeParse(body);
        if (!response.ok || !parsed.success) {
          throw new Error("Background category sales CSV delivery is unavailable.");
        }
        const url = new URL(window.location.href);
        url.searchParams.set("exportJob", parsed.data.result.jobId);
        window.history.replaceState(null, "", url);
        setCsvExportRequestId(null);
        setCsvExportJobId(parsed.data.result.jobId);
        setCsvExportJobUnavailable(false);
        setCsvExportJobStatus({ status: parsed.data.result.status, mailStatus: "pending" });
        return;
      }
      const url = new URL(
        "/api/cms/v1/ops/tancommerceExportCategorySalesReportCsv",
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
        throw new Error("Category sales CSV export failed.");
      }
      const parsed = z.object({ result: categorySalesCsvExportSchema }).safeParse(body);
      if (!parsed.success) {
        throw new Error("Category sales CSV export response was invalid.");
      }
      const exported = parsed.data.result;
      if (exported.status === "limit_exceeded") {
        setCsvExportMessage(
          `The filtered report has ${exported.rowCount} rows. Refine the search to export at most ${exported.rowLimit} rows.`,
        );
        return;
      }
      downloadCsv(exported.fileName, exported.csv);
      setCsvExportMessage(
        `Downloaded ${exported.rowCount} category row${exported.rowCount === 1 ? "" : "s"}${exported.complete ? "." : ". The exported report is marked incomplete."}`,
      );
    } catch {
      setCsvExportMessage(
        totalItems > pageSize
          ? "Multi-page CSV delivery is not configured. The host needs a current staff identity resolver, a secure app origin, a mail adapter, and a running CMS scheduler."
          : "Category sales CSV export is unavailable. Check staff access and retry.",
      );
    } finally {
      setCsvExportBusy(false);
    }
  }

  async function refreshCategorySalesCsvExportJob() {
    const jobId = csvExportJobId;
    if (!jobId) {
      return;
    }
    setCsvExportBusy(true);
    try {
      const url = new URL(
        "/api/cms/v1/ops/tancommerceGetCategorySalesReportCsvExportJob",
        window.location.origin,
      );
      url.searchParams.set("input", JSON.stringify({ jobId }));
      const response = await fetch(url, {
        headers: { accept: "application/json" },
        cache: "no-store",
        credentials: "same-origin",
      });
      const body: unknown = response.ok ? await response.json().catch(() => null) : null;
      const parsed = z.object({ result: categorySalesCsvExportJobStatusSchema }).safeParse(body);
      setCsvExportJobStatus(parsed.success ? parsed.data.result : null);
      setCsvExportJobUnavailable(!parsed.success);
    } catch {
      setCsvExportJobStatus(null);
      setCsvExportJobUnavailable(true);
    } finally {
      setCsvExportBusy(false);
    }
  }

  async function downloadQueuedCategorySalesCsv() {
    const jobId = csvExportJobId;
    if (!jobId) {
      return;
    }
    setCsvExportBusy(true);
    try {
      const url = new URL(
        "/api/cms/v1/ops/tancommerceDownloadCategorySalesReportCsvExport",
        window.location.origin,
      );
      url.searchParams.set("input", JSON.stringify({ jobId }));
      const response = await fetch(url, {
        headers: { accept: "application/json" },
        cache: "no-store",
        credentials: "same-origin",
      });
      const body: unknown = response.ok ? await response.json().catch(() => null) : null;
      const parsed = z.object({ result: categorySalesCsvExportJobDownloadSchema }).safeParse(body);
      if (!parsed.success) {
        throw new Error("The category sales CSV is unavailable.");
      }
      downloadCsv(parsed.data.result.fileName, parsed.data.result.csv);
      setCsvExportMessage(
        csvExportJobStatus?.complete === false
          ? "Downloaded the queued category sales CSV. The report is marked incomplete."
          : "Downloaded the queued category sales CSV.",
      );
    } catch {
      setCsvExportMessage(
        "The category sales CSV is unavailable or has expired. Refresh status and retry.",
      );
    } finally {
      setCsvExportBusy(false);
    }
  }

  const content = (
    <main className="cms-commerce-admin">
      <h1>Category sales report</h1>
      <p>
        Paid product units and tax-exclusive net sales grouped by product category and currency,
        using store-local order placement dates. Products assigned to more than one category appear
        in each category, and child-category sales roll up to parents.
      </p>
      {csvExportJobId ? (
        <section aria-label="Category sales CSV export" aria-live="polite">
          <h2>CSV export status</h2>
          <p role="status">
            {csvExportJobUnavailable
              ? "This export is unavailable. Confirm you are signed in as the staff account that requested it."
              : csvExportJobStatus?.status === "queued"
                ? "This report spans multiple pages. The export is queued, and we will email a secure download link when it is ready."
                : csvExportJobStatus?.status === "processing"
                  ? "The export is processing. We will email a secure download link when it is ready."
                  : csvExportJobStatus?.status === "ready"
                    ? csvExportJobStatus.mailStatus === "failed"
                      ? "The CSV is ready. Email delivery failed, so download it here while signed in."
                      : csvExportJobStatus.complete === false
                        ? "The CSV is ready to download. The report is marked incomplete."
                        : "The CSV is ready to download."
                    : csvExportJobStatus?.status === "expired"
                      ? "This CSV has expired. Start a new export from the report."
                      : csvExportJobStatus?.failureCode === "authorization_revoked"
                        ? "The export stopped because the requesting staff access was revoked."
                        : csvExportJobStatus?.failureCode === "row_limit"
                          ? "This report exceeds the supported CSV row limit. Refine the report filters and try again."
                          : "The export failed. You can retry it from the report."}
          </p>
          {csvExportMessage ? <p role="status">{csvExportMessage}</p> : null}
          {(csvExportJobStatus?.status === "queued" ||
            csvExportJobStatus?.status === "processing" ||
            csvExportJobUnavailable) && (
            <button
              type="button"
              onClick={() => void refreshCategorySalesCsvExportJob()}
              disabled={csvExportBusy}
            >
              Refresh export status
            </button>
          )}
          {csvExportJobStatus?.status === "ready" ? (
            <button
              type="button"
              onClick={() => void downloadQueuedCategorySalesCsv()}
              disabled={csvExportBusy}
            >
              {csvExportBusy ? "Preparing CSV…" : "Download ready CSV"}
            </button>
          ) : null}
        </section>
      ) : null}
      <form method="get" action="/admin/category-sales-report" role="search">
        <label htmlFor="category-sales-start-date">From date</label>
        <input
          id="category-sales-start-date"
          type="date"
          name="startDate"
          required
          defaultValue={search.startDate}
        />
        <label htmlFor="category-sales-end-date">Through date</label>
        <input
          id="category-sales-end-date"
          type="date"
          name="endDate"
          required
          defaultValue={search.endDate}
        />
        <label htmlFor="category-sales-compare-to">Compare with</label>
        <select
          id="category-sales-compare-to"
          name="compareTo"
          defaultValue={search.compareTo ?? ""}
        >
          <option value="">No comparison</option>
          <option value="previous_period">Previous period</option>
          <option value="previous_year">Previous year</option>
        </select>
        <label htmlFor="category-sales-search">Search categories</label>
        <input id="category-sales-search" name="q" type="search" defaultValue={query} />
        <label htmlFor="category-sales-page-size">Rows per page</label>
        <select
          id="category-sales-page-size"
          name="pageSize"
          defaultValue={search.pageSize ?? "25"}
        >
          <option value="10">10</option>
          <option value="25">25</option>
          <option value="50">50</option>
          <option value="100">100</option>
        </select>
        <input type="hidden" name="page" value={Math.min(currentPage, totalPages || 1)} />
        {search.sortBy ? <input type="hidden" name="sortBy" value={search.sortBy} /> : null}
        {search.direction ? (
          <input type="hidden" name="direction" value={search.direction} />
        ) : null}
        {search.categoryId ? (
          <input type="hidden" name="categoryId" value={search.categoryId} />
        ) : null}
        {comparisonCategoryIds.length ? (
          <input type="hidden" name="compareIds" value={JSON.stringify(comparisonCategoryIds)} />
        ) : null}
        <button type="submit">Run category sales report</button>
      </form>
      {result.reportUnavailable ? (
        <p role="alert">Category sales report is unavailable. Check the dates and staff access.</p>
      ) : report ? (
        <>
          <p>
            {report.ordersIncluded} eligible orders from {report.startDate} through {report.endDate}{" "}
            ({report.timeZone}). Dates use order placement time.
          </p>
          <button
            type="button"
            onClick={() => void exportCategorySalesCsv()}
            disabled={csvExportBusy}
          >
            {csvExportBusy ? "Preparing category sales CSV" : "Download category sales CSV"}
          </button>
          <p>
            The CSV includes every matching category row across report pages and whole-store totals
            by currency. Period-comparison rows are not included. Exports are capped at 5,000
            category-and-currency rows.
          </p>
          {csvExportMessage ? <p role="status">{csvExportMessage}</p> : null}
          {!report.complete ? (
            <p role="alert">
              This report is incomplete. {report.ordersMissingSalesSnapshot} order
              {report.ordersMissingSalesSnapshot === 1 ? " is" : "s are"} missing a complete saved
              product pricing breakdown, and {report.ordersMissingRefundAllocation} order
              {report.ordersMissingRefundAllocation === 1 ? " has" : "s have"} refunds that cannot
              be allocated to categories safely.
            </p>
          ) : null}
          <section aria-labelledby="category-sales-summary-heading">
            <h2 id="category-sales-summary-heading">Category sales summary</h2>
            <p>
              Counts combine currencies. Net sales stay separate by currency. These summary values
              use whole-store totals and do not change with category filters or table search.
            </p>
            <div className="cms-commerce-summary-grid">
              {summaryMetrics.map((metric) => (
                <article className="cms-commerce-summary-card" key={metric.id}>
                  <h3>
                    {metric.label}
                    {metric.currency ? ` (${metric.currency})` : ""}
                  </h3>
                  <dl>
                    <div>
                      <dt>Current period</dt>
                      <dd>{formatCategorySalesMetricValue(metric.current, metric.currency)}</dd>
                    </div>
                    {metric.comparison !== null ? (
                      <div>
                        <dt>Comparison period</dt>
                        <dd>
                          {formatCategorySalesMetricValue(metric.comparison, metric.currency)}
                        </dd>
                      </div>
                    ) : null}
                  </dl>
                  {metric.change.status === "calculated" ? (
                    <p>
                      Change from comparison period{" "}
                      <strong>{formatCategorySalesMetricChange(metric.change.ratio)}</strong>
                    </p>
                  ) : metric.change.status === "new" ? (
                    <p>New in current period</p>
                  ) : null}
                </article>
              ))}
            </div>
            {summaryMetrics.some((metric) => metric.change.status === "incomplete") ? (
              <p role="status">
                Percentage changes are hidden because one or both comparison periods are incomplete.
              </p>
            ) : null}
          </section>
          <CategorySalesReportChart
            current={report}
            comparison={periodComparison?.report ?? undefined}
          />
          {periodComparison ? (
            <section aria-labelledby="category-sales-period-comparison-heading">
              <h2 id="category-sales-period-comparison-heading">Period comparison</h2>
              {periodComparison.reportUnavailable || !periodComparison.report ? (
                <p role="alert">
                  The{" "}
                  {periodComparison.compareTo === "previous_year"
                    ? "previous-year"
                    : "previous-period"}{" "}
                  comparison is unavailable. Current-period category sales remain available.
                </p>
              ) : (
                <>
                  <p>
                    Comparing whole-store totals for {report.startDate} through {report.endDate}{" "}
                    with {periodComparison.startDate} through {periodComparison.endDate}. Totals
                    stay separate by currency. Category rows below compare the selected categories
                    or categories on the current page.
                  </p>
                  {!periodComparison.report.complete ? (
                    <p role="alert">
                      Period comparison totals may be incomplete.{" "}
                      {periodComparison.report.ordersMissingSalesSnapshot} order
                      {periodComparison.report.ordersMissingSalesSnapshot === 1
                        ? " is"
                        : "s are"}{" "}
                      missing a complete saved product pricing breakdown, and{" "}
                      {periodComparison.report.ordersMissingRefundAllocation} order
                      {periodComparison.report.ordersMissingRefundAllocation === 1
                        ? " has"
                        : "s have"}{" "}
                      refunds that cannot be allocated to categories safely.
                    </p>
                  ) : null}
                  {periodComparisonRows.length > 0 ? (
                    <AdminDataTable
                      caption="Whole-store period comparison by currency"
                      rows={periodComparisonRows}
                      getRowId={(row) => row.currency}
                      columns={[
                        { id: "currency", label: "Currency", render: (row) => row.currency },
                        {
                          id: "itemsSold",
                          label: "Units sold, current vs comparison",
                          render: (row) => `${row.currentItemsSold} vs ${row.previousItemsSold}`,
                        },
                        {
                          id: "netSales",
                          label: "Net sales, current vs comparison",
                          render: (row) =>
                            `${formatMoney({ amount: row.currentNetSales, currency: row.currency })} vs ${formatMoney({ amount: row.previousNetSales, currency: row.currency })}`,
                        },
                        {
                          id: "orders",
                          label: "Orders, current vs comparison",
                          render: (row) => `${row.currentOrders} vs ${row.previousOrders}`,
                        },
                      ]}
                    />
                  ) : (
                    <p role="status">Neither period has eligible product sales.</p>
                  )}
                  <h3>Category sales by currency</h3>
                  <p>
                    {periodComparisonCategoryIds.length > 0
                      ? "Rows compare the selected categories across both periods."
                      : "Rows compare categories on the current report page across both periods."}{" "}
                    A category and currency missing from one period is shown as zero for that
                    period. No currency conversion is applied.
                  </p>
                  {categoryPeriodComparisonRows.length > 0 ? (
                    <AdminDataTable
                      caption="Category period comparison by currency"
                      rows={categoryPeriodComparisonRows}
                      getRowId={(row) => row.categoryId + ":" + row.currency}
                      columns={[
                        { id: "category", label: "Category", render: (row) => row.categoryName },
                        { id: "currency", label: "Currency", render: (row) => row.currency },
                        {
                          id: "products",
                          label: "Products, current vs comparison",
                          render: (row) =>
                            String(row.currentProducts) + " vs " + row.previousProducts,
                        },
                        {
                          id: "itemsSold",
                          label: "Units sold, current vs comparison",
                          render: (row) =>
                            String(row.currentItemsSold) + " vs " + row.previousItemsSold,
                        },
                        {
                          id: "netSales",
                          label: "Net sales, current vs comparison",
                          render: (row) =>
                            formatMoney({ amount: row.currentNetSales, currency: row.currency }) +
                            " vs " +
                            formatMoney({ amount: row.previousNetSales, currency: row.currency }),
                        },
                        {
                          id: "orders",
                          label: "Orders, current vs comparison",
                          render: (row) => String(row.currentOrders) + " vs " + row.previousOrders,
                        },
                      ]}
                    />
                  ) : (
                    <p role="status">
                      {periodComparisonCategoryIds.length > 0
                        ? "No selected categories have eligible product sales in either period."
                        : "No categories on the current report page have eligible product sales to compare."}
                    </p>
                  )}
                </>
              )}
            </section>
          ) : null}
          {search.categoryId ? (
            <p>
              Showing one selected category.{" "}
              <a
                href={reportHref({
                  startDate: report.startDate,
                  endDate: report.endDate,
                  compareTo: search.compareTo,
                  q: query,
                  comparisonCategoryIds,
                  pageSize: String(pageSize),
                  sortBy,
                  direction: search.direction ?? (sortBy === "category" ? "asc" : "desc"),
                })}
              >
                Show all matching categories
              </a>
            </p>
          ) : null}
          <section aria-labelledby="category-sales-comparison-picker-heading">
            <h2 id="category-sales-comparison-picker-heading">Compare categories</h2>
            <p>
              Search the catalog and choose up to {categoryComparisonLimit} categories, including
              categories with no sales in this date range.
            </p>
            <form method="get" action="/admin/category-sales-report">
              <input type="hidden" name="startDate" value={report.startDate} />
              <input type="hidden" name="endDate" value={report.endDate} />
              {search.datePreset ? (
                <input type="hidden" name="datePreset" value={search.datePreset} />
              ) : null}
              {search.compareTo ? (
                <input type="hidden" name="compareTo" value={search.compareTo} />
              ) : null}
              {query ? <input type="hidden" name="q" value={query} /> : null}
              {search.categoryId ? (
                <input type="hidden" name="categoryId" value={search.categoryId} />
              ) : null}
              {search.cursor ? <input type="hidden" name="cursor" value={search.cursor} /> : null}
              {search.page ? <input type="hidden" name="page" value={search.page} /> : null}
              <input type="hidden" name="pageSize" value={pageSize} />
              {sortBy ? <input type="hidden" name="sortBy" value={sortBy} /> : null}
              {search.direction ? (
                <input type="hidden" name="direction" value={search.direction} />
              ) : null}
              <label htmlFor="category-sales-comparison-search">Category name</label>
              <input
                id="category-sales-comparison-search"
                name="categorySearch"
                type="search"
                maxLength={100}
                defaultValue={search.categorySearch ?? ""}
              />
              <button type="submit">Search categories</button>
              {categoryPickerUnavailable ? (
                <p role="alert">
                  Category comparison options are unavailable. The current report remains available.
                </p>
              ) : null}
              {categoryPicker ? (
                <fieldset>
                  <legend>Categories to compare</legend>
                  {[
                    ...categoryPicker.selected,
                    ...categoryPicker.items.filter(
                      ({ id }) => !categoryPicker.selected.some((selected) => selected.id === id),
                    ),
                  ].map(({ id, name }) => (
                    <label key={id}>
                      <input
                        type="checkbox"
                        name="compareIds"
                        value={id}
                        defaultChecked={comparisonCategoryIds.includes(id)}
                        disabled={
                          !comparisonCategoryIds.includes(id) &&
                          comparisonCategoryIds.length >= categoryComparisonLimit
                        }
                      />
                      {name}
                    </label>
                  ))}
                  {categoryPicker.missingSelectedIds.map((id) => (
                    <label key={id}>
                      <input
                        type="checkbox"
                        name="compareIds"
                        value={id}
                        defaultChecked
                        aria-label={`Unavailable category ${id}`}
                      />
                      Unavailable category ({id})
                    </label>
                  ))}
                  {categoryPicker.items.length === 0 && search.categorySearch ? (
                    <p role="status">No categories match this name.</p>
                  ) : null}
                  <button type="submit">Apply category comparison</button>
                </fieldset>
              ) : null}
              {categoryPicker?.nextCursor ? (
                <a
                  href={`/admin/category-sales-report?${new URLSearchParams({
                    startDate: report.startDate,
                    endDate: report.endDate,
                    categoryPickerCursor: categoryPicker.nextCursor,
                    ...(search.categorySearch ? { categorySearch: search.categorySearch } : null),
                    ...(search.datePreset ? { datePreset: search.datePreset } : null),
                    ...(search.compareTo ? { compareTo: search.compareTo } : null),
                    ...(query ? { q: query } : null),
                    ...(search.categoryId ? { categoryId: search.categoryId } : null),
                    ...(search.cursor ? { cursor: search.cursor } : null),
                    ...(search.page ? { page: String(search.page) } : null),
                    pageSize: String(pageSize),
                    ...(search.sortBy ? { sortBy: search.sortBy } : null),
                    ...(search.direction ? { direction: search.direction } : null),
                    ...(comparisonCategoryIds.length
                      ? { compareIds: JSON.stringify(comparisonCategoryIds) }
                      : null),
                  })}`}
                >
                  More matching categories
                </a>
              ) : null}
            </form>
          </section>
          {comparisonCategoryIds.length ? (
            <section aria-labelledby="category-sales-comparison-heading">
              <h2 id="category-sales-comparison-heading">Selected category comparison</h2>
              <p>
                Comparing {comparisonCategoryIds.length} selected categor
                {comparisonCategoryIds.length === 1 ? "y" : "ies"}. Select up to{" "}
                {categoryComparisonLimit} categories. Categories without sales in this date range
                have no comparison row.
              </p>
              {report.comparisonItems.length > 0 ? (
                <AdminDataTable
                  caption="Selected category comparison by currency"
                  rows={report.comparisonItems}
                  getRowId={(row) => `${row.categoryId}:${row.currency}`}
                  columns={[
                    { id: "category", label: "Category", render: (row) => row.categoryName },
                    { id: "currency", label: "Currency", render: (row) => row.currency },
                    { id: "products", label: "Products", render: (row) => row.products },
                    { id: "itemsSold", label: "Units sold", render: (row) => row.itemsSold },
                    {
                      id: "netSales",
                      label: "Net sales",
                      render: (row) =>
                        formatMoney({ amount: row.netSales, currency: row.currency }),
                    },
                    { id: "orders", label: "Orders", render: (row) => row.orders },
                  ]}
                />
              ) : (
                <p role="status">No selected categories have sales in this date range.</p>
              )}
              <a
                href={reportHref({
                  startDate: report.startDate,
                  endDate: report.endDate,
                  compareTo: search.compareTo,
                  q: query,
                  categoryId: search.categoryId,
                  cursor: String(pageOffset),
                  pageSize: String(pageSize),
                  sortBy,
                  direction: search.direction ?? (sortBy === "category" ? "asc" : "desc"),
                })}
              >
                Clear category comparison
              </a>
            </section>
          ) : null}
          <h2>Whole-store sales totals by currency</h2>
          <p>
            Totals are for the full date range and are not narrowed by category filters or search.
            Category rows can sum above these totals because category assignments overlap and
            parents include child sales.
          </p>
          {report.totalsByCurrency.length > 0 ? (
            <ul aria-label="Category sales totals by currency">
              {report.totalsByCurrency.map(({ currency, itemsSold, netSales, orders }) => (
                <li key={currency}>
                  {currency}: {itemsSold} units, {formatMoney({ amount: netSales, currency })} net
                  sales across {orders} orders
                </li>
              ))}
            </ul>
          ) : (
            <p role="status">No eligible product sales were found for these dates.</p>
          )}
          <nav aria-label="Category sales report sorting">
            {reportSortFields.map((field) => {
              const defaultDirection = field === "category" ? "asc" : "desc";
              const currentDirection = search.direction ?? (sortBy === "category" ? "asc" : "desc");
              const direction =
                field === sortBy ? (currentDirection === "asc" ? "desc" : "asc") : defaultDirection;
              const labels: Record<SortBy, string> = {
                category: "Category",
                products: "Products",
                itemsSold: "Units sold",
                netSales: "Net sales",
                orders: "Orders",
              };
              return (
                <a
                  key={field}
                  href={reportHref({
                    startDate: report.startDate,
                    endDate: report.endDate,
                    compareTo: search.compareTo,
                    q: query,
                    categoryId: search.categoryId,
                    comparisonCategoryIds,
                    pageSize: String(pageSize),
                    sortBy: field,
                    direction,
                  })}
                  aria-current={field === sortBy ? "page" : undefined}
                >
                  Sort by {labels[field]}
                </a>
              );
            })}
          </nav>
          <AdminDataTable
            caption="Product category sales by currency"
            rows={report.items}
            getRowId={(row) => `${row.categoryId}:${row.currency}`}
            columns={[
              {
                id: "category",
                label: "Category",
                render: (row) => (
                  <>
                    <a
                      href={reportHref({
                        startDate: report.startDate,
                        endDate: report.endDate,
                        compareTo: search.compareTo,
                        q: query,
                        categoryId: row.categoryId,
                        comparisonCategoryIds,
                        pageSize: String(pageSize),
                        sortBy,
                        direction: search.direction ?? (sortBy === "category" ? "asc" : "desc"),
                      })}
                    >
                      {row.categoryName}
                    </a>{" "}
                    {comparisonCategoryIds.includes(row.categoryId) ||
                    comparisonCategoryIds.length < categoryComparisonLimit ? (
                      <a
                        href={reportHref({
                          startDate: report.startDate,
                          endDate: report.endDate,
                          compareTo: search.compareTo,
                          q: query,
                          categoryId: search.categoryId,
                          cursor: String(pageOffset),
                          pageSize: String(pageSize),
                          sortBy,
                          direction: search.direction ?? (sortBy === "category" ? "asc" : "desc"),
                          comparisonCategoryIds: comparisonCategoryIds.includes(row.categoryId)
                            ? comparisonCategoryIds.filter(
                                (categoryId) => categoryId !== row.categoryId,
                              )
                            : [...comparisonCategoryIds, row.categoryId],
                        })}
                      >
                        {comparisonCategoryIds.includes(row.categoryId)
                          ? `Remove ${row.categoryName} from comparison`
                          : `Add ${row.categoryName} to comparison`}
                      </a>
                    ) : (
                      <span>Comparison limit reached</span>
                    )}
                  </>
                ),
              },
              { id: "currency", label: "Currency", render: (row) => row.currency },
              {
                id: "products",
                label: "Products",
                render: (row) => (
                  <a
                    aria-label={`View category sales for ${row.categoryName} (${row.products} ${row.products === 1 ? "product" : "products"})`}
                    href={reportHref({
                      startDate: report.startDate,
                      endDate: report.endDate,
                      compareTo: search.compareTo,
                      q: query,
                      categoryId: row.categoryId,
                      comparisonCategoryIds,
                      pageSize: String(pageSize),
                      sortBy,
                      direction: search.direction ?? (sortBy === "category" ? "asc" : "desc"),
                    })}
                  >
                    {row.products}
                  </a>
                ),
              },
              { id: "itemsSold", label: "Units sold", render: (row) => row.itemsSold },
              {
                id: "netSales",
                label: "Net sales",
                render: (row) => formatMoney({ amount: row.netSales, currency: row.currency }),
              },
              { id: "orders", label: "Orders", render: (row) => row.orders },
            ]}
          />
          {report.items.length === 0 && totalItems === 0 ? (
            <p role="status">No product categories match this report and search.</p>
          ) : null}
          {currentPageOutOfRange ? (
            <p role="alert">
              Page {currentPage} is beyond the {totalPages} available report pages. Choose a page
              from 1 to {totalPages}.
            </p>
          ) : null}
          {totalItems > 0 ? (
            <>
              <p role="status">
                {currentPageOutOfRange
                  ? `Page ${currentPage} of ${totalPages}. No rows shown. ${totalItems} matching rows.`
                  : `Page ${currentPage} of ${totalPages}. Showing ${pageOffset + 1} to ${Math.min(pageOffset + report.items.length, totalItems)} of ${totalItems} rows.`}
              </p>
              <form method="get" action="/admin/category-sales-report">
                <input type="hidden" name="startDate" value={report.startDate} />
                <input type="hidden" name="endDate" value={report.endDate} />
                {search.datePreset ? (
                  <input type="hidden" name="datePreset" value={search.datePreset} />
                ) : null}
                {search.compareTo ? (
                  <input type="hidden" name="compareTo" value={search.compareTo} />
                ) : null}
                {query ? <input type="hidden" name="q" value={query} /> : null}
                {search.categoryId ? (
                  <input type="hidden" name="categoryId" value={search.categoryId} />
                ) : null}
                {comparisonCategoryIds.length ? (
                  <input
                    type="hidden"
                    name="compareIds"
                    value={JSON.stringify(comparisonCategoryIds)}
                  />
                ) : null}
                <input type="hidden" name="sortBy" value={sortBy} />
                <input
                  type="hidden"
                  name="direction"
                  value={search.direction ?? (sortBy === "category" ? "asc" : "desc")}
                />
                <input type="hidden" name="pageSize" value={pageSize} />
                <label htmlFor="category-sales-page-number">Go to page</label>
                <input
                  id="category-sales-page-number"
                  name="page"
                  type="number"
                  min={1}
                  max={totalPages}
                  defaultValue={Math.min(currentPage, totalPages)}
                  required
                />
                <button type="submit">Go to page</button>
              </form>
              <nav aria-label="Category sales report pagination">
                {currentPage > 1 ? (
                  <a
                    href={reportHref({
                      startDate: report.startDate,
                      endDate: report.endDate,
                      compareTo: search.compareTo,
                      q: query,
                      categoryId: search.categoryId,
                      cursor: String(
                        currentPageOutOfRange
                          ? Math.max(0, (totalPages - 1) * pageSize)
                          : Math.max(0, pageOffset - pageSize),
                      ),
                      comparisonCategoryIds,
                      pageSize: String(pageSize),
                      sortBy,
                      direction: search.direction ?? (sortBy === "category" ? "asc" : "desc"),
                    })}
                  >
                    Previous page
                  </a>
                ) : (
                  <span aria-disabled="true">Previous page</span>
                )}
                {report.nextCursor && !currentPageOutOfRange ? (
                  <a
                    href={reportHref({
                      startDate: report.startDate,
                      endDate: report.endDate,
                      compareTo: search.compareTo,
                      q: query,
                      categoryId: search.categoryId,
                      cursor: report.nextCursor,
                      comparisonCategoryIds,
                      pageSize: String(pageSize),
                      sortBy,
                      direction: search.direction ?? (sortBy === "category" ? "asc" : "desc"),
                    })}
                  >
                    Next page
                  </a>
                ) : (
                  <span aria-disabled="true">Next page</span>
                )}
              </nav>
            </>
          ) : null}
          <p>
            This bounded report attributes refunded units and net amounts to original order
            placement dates when the saved refund ledger includes item allocations. It does not
            provide date-paid filtering, refund-date adjustments, comparison charts, background CSV
            delivery, or historical catalog snapshots for categories that have since been deleted or
            changed.
          </p>
        </>
      ) : (
        <p role="status">Choose a date range to run the category sales report.</p>
      )}
    </main>
  );

  return canRead ? <AdminShell>{content}</AdminShell> : content;
}
