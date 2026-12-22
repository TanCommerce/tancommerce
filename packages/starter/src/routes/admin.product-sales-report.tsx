import { adminPath, hasPermission } from "@tanstack/cms-core";
import { AdminShell } from "@tanstack/cms-ui-react/primitives";
import { createFileRoute } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { formatMoney } from "tancommerce/money";
import { useState } from "react";
import { z } from "zod";
import { AdminDataTable } from "../admin-data-table.tsx";
import { cmsCheckoutRequest } from "../checkout-host.ts";
import { privateHeaders } from "../checkout-client.ts";
import "../admin-commerce.css";

const reportSortFields = ["product", "sku", "itemsSold", "netSales", "orders"] as const;
const searchSchema = z.object({
  startDate: z.iso.date().optional(),
  endDate: z.iso.date().optional(),
  productId: z.string().min(1).max(256).optional(),
  q: z.string().trim().max(100).optional(),
  cursor: z
    .string()
    .regex(/^(0|[1-9]\d{0,14})$/)
    .optional(),
  sortBy: z.enum(reportSortFields).optional(),
  direction: z.enum(["asc", "desc"]).optional(),
});
const productSalesReportSchema = z.object({
  startDate: z.iso.date(),
  endDate: z.iso.date(),
  timeZone: z.string().min(1),
  dateBasis: z.literal("order_placement"),
  refundAttribution: z.literal("original_order_placement"),
  ordersIncluded: z.int().nonnegative(),
  ordersMissingSalesSnapshot: z.int().nonnegative(),
  ordersMissingRefundAllocation: z.int().nonnegative(),
  complete: z.boolean(),
  totalsByCurrency: z.array(
    z.object({
      currency: z.string().regex(/^[A-Z]{3}$/),
      itemsSold: z.int().nonnegative(),
      netSales: z.int().nonnegative(),
      orders: z.int().nonnegative(),
    }),
  ),
  items: z.array(
    z.object({
      variantId: z.string().min(1),
      productId: z.string().min(1).nullable(),
      productTitle: z.string().min(1),
      sku: z.string().min(1).nullable(),
      currency: z.string().regex(/^[A-Z]{3}$/),
      itemsSold: z.int().nonnegative(),
      netSales: z.int().nonnegative(),
      orders: z.int().nonnegative(),
    }),
  ),
  nextCursor: z.string().nullable(),
});
type ProductSalesReport = z.infer<typeof productSalesReportSchema>;
type SortBy = (typeof reportSortFields)[number];
type Direction = "asc" | "desc";
const productSalesCsvExportSchema = z.discriminatedUnion("status", [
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

function downloadCsv(fileName: string, csv: string) {
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

async function loadProductSalesReport(
  request: Request,
  input: {
    startDate?: string;
    endDate?: string;
    productId?: string;
    q?: string;
    cursor?: string;
    sortBy: SortBy;
    direction?: Direction;
  },
) {
  if (!input.startDate && !input.endDate) {
    return { report: null, reportUnavailable: false };
  }
  if (!input.startDate || !input.endDate) {
    return { report: null, reportUnavailable: true };
  }
  try {
    const response = await cmsCheckoutRequest(request, "tancommerceGetProductSalesReport", {
      startDate: input.startDate,
      endDate: input.endDate,
      ...(input.productId ? { productId: input.productId } : null),
      ...(input.q ? { search: input.q } : null),
      ...(input.cursor ? { cursor: input.cursor } : null),
      sortBy: input.sortBy,
      ...(input.direction ? { direction: input.direction } : null),
      limit: 20,
    });
    if (!response.ok) {
      return { report: null, reportUnavailable: true };
    }
    const body: unknown = await response.json();
    const parsed = z.object({ result: productSalesReportSchema }).safeParse(body);
    return parsed.success
      ? { report: parsed.data.result, reportUnavailable: false }
      : { report: null, reportUnavailable: true };
  } catch {
    return { report: null, reportUnavailable: true };
  }
}

const load = createServerFn({ method: "GET" })
  .validator(searchSchema)
  .handler(async ({ data }) =>
    loadProductSalesReport(getRequest(), {
      ...data,
      sortBy: data.sortBy ?? "itemsSold",
    }),
  );

function reportHref(input: {
  startDate?: string;
  endDate?: string;
  productId?: string;
  q?: string;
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
  if (input.productId) {
    params.set("productId", input.productId);
  }
  if (input.q) {
    params.set("q", input.q);
  }
  return `${adminPath("/product-sales-report")}?${params}`;
}

export const Route = createFileRoute("/admin/product-sales-report")({
  validateSearch: searchSchema,
  loaderDeps: ({ search }) => search,
  loader: ({ deps }) => load({ data: { ...deps, sortBy: deps.sortBy ?? "itemsSold" } }),
  headers: () => privateHeaders,
  head: () => ({ meta: [{ title: "Product sales report · Admin" }] }),
  component: ProductSalesReportScreen,
});

function ProductSalesReportScreen() {
  const result = Route.useLoaderData();
  const search = Route.useSearch();
  const { session } = Route.useRouteContext();
  const [csvExportBusy, setCsvExportBusy] = useState(false);
  const [csvExportMessage, setCsvExportMessage] = useState("");
  const canRead =
    (session.isAdmin || session.role === "editor") &&
    !session.agent &&
    !session.scope?.apiKeyId &&
    !session.scope?.collections &&
    hasPermission(session, "content.read");
  const report: ProductSalesReport | null = result.report;
  const query = search.q?.trim() || undefined;
  const sortBy = search.sortBy ?? "itemsSold";
  const direction = search.direction ?? (sortBy === "product" || sortBy === "sku" ? "asc" : "desc");

  async function exportProductSalesCsv() {
    if (!report) {
      return;
    }
    setCsvExportBusy(true);
    setCsvExportMessage("Preparing product sales CSV.");
    try {
      const url = new URL(
        "/api/cms/v1/ops/tancommerceExportProductSalesReportCsv",
        window.location.origin,
      );
      url.searchParams.set(
        "input",
        JSON.stringify({
          startDate: report.startDate,
          endDate: report.endDate,
          ...(search.productId ? { productId: search.productId } : null),
          ...(query ? { search: query } : null),
          sortBy,
          direction,
        }),
      );
      const response = await fetch(url, {
        headers: { accept: "application/json" },
        cache: "no-store",
        credentials: "same-origin",
      });
      const body: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error("Product sales CSV export failed.");
      }
      const parsed = z.object({ result: productSalesCsvExportSchema }).safeParse(body);
      if (!parsed.success) {
        throw new Error("Product sales CSV export response was invalid.");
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
        `Downloaded ${exported.rowCount} product row${exported.rowCount === 1 ? "" : "s"}${exported.complete ? "." : ". The exported report is marked incomplete."}`,
      );
    } catch {
      setCsvExportMessage("Product sales CSV export is unavailable. Check staff access and retry.");
    } finally {
      setCsvExportBusy(false);
    }
  }

  const content = (
    <main className="cms-commerce-admin">
      <h1>Product sales report</h1>
      <p>
        Paid product units and tax-exclusive net sales from saved orders, grouped by product variant
        and currency using the store-local order placement date.
      </p>
      <form method="get" action={adminPath("/product-sales-report")} role="search">
        <label htmlFor="product-sales-start-date">From date</label>
        <input
          id="product-sales-start-date"
          type="date"
          name="startDate"
          required
          defaultValue={search.startDate}
        />
        <label htmlFor="product-sales-end-date">Through date</label>
        <input
          id="product-sales-end-date"
          type="date"
          name="endDate"
          required
          defaultValue={search.endDate}
        />
        {search.productId ? (
          <input type="hidden" name="productId" value={search.productId} />
        ) : null}
        <label htmlFor="product-sales-search">Search product title or SKU</label>
        <input id="product-sales-search" name="q" type="search" defaultValue={query} />
        <button type="submit">Run product sales report</button>
      </form>
      {result.reportUnavailable ? (
        <p role="alert">Product sales report is unavailable. Check the dates and staff access.</p>
      ) : report ? (
        <>
          <p>
            {report.ordersIncluded} eligible orders from {report.startDate} through {report.endDate}{" "}
            ({report.timeZone}). The report uses order placement dates.
          </p>
          {!report.complete ? (
            <p role="alert">
              This report is incomplete. {report.ordersMissingSalesSnapshot} order
              {report.ordersMissingSalesSnapshot === 1 ? " is" : "s are"} missing a complete saved
              product pricing breakdown, and {report.ordersMissingRefundAllocation} order
              {report.ordersMissingRefundAllocation === 1 ? " has" : "s have"} refunds that cannot
              be allocated to products safely.
            </p>
          ) : null}
          <button
            type="button"
            onClick={() => void exportProductSalesCsv()}
            disabled={csvExportBusy}
          >
            {csvExportBusy ? "Preparing CSV…" : "Download product sales CSV"}
          </button>
          {csvExportMessage ? <p role="status">{csvExportMessage}</p> : null}
          <h2>Sales totals by currency</h2>
          <p>
            Sales totals cover the full date range and are not narrowed by the exact product filter
            or product search.
          </p>
          {search.productId ? (
            <p role="status">
              Product rows are filtered to product ID {search.productId}.{" "}
              <a
                href={reportHref({
                  startDate: report.startDate,
                  endDate: report.endDate,
                  q: query,
                  sortBy,
                  direction,
                })}
              >
                Clear exact product filter
              </a>
            </p>
          ) : null}
          {report.totalsByCurrency.length > 0 ? (
            <ul aria-label="Product sales totals by currency">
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
          <nav aria-label="Product sales report sorting">
            {reportSortFields.map((field) => {
              const defaultDirection = ["product", "sku"].includes(field) ? "asc" : "desc";
              const currentDirection =
                search.direction ?? (["product", "sku"].includes(sortBy) ? "asc" : "desc");
              const direction =
                field === sortBy ? (currentDirection === "asc" ? "desc" : "asc") : defaultDirection;
              const labels: Record<SortBy, string> = {
                product: "Product",
                sku: "SKU",
                itemsSold: "Units sold",
                netSales: "Net sales",
                orders: "Orders",
              };
              const label = labels[field];
              return (
                <a
                  key={field}
                  href={reportHref({
                    startDate: report.startDate,
                    endDate: report.endDate,
                    productId: search.productId,
                    q: query,
                    sortBy: field,
                    direction,
                  })}
                  aria-current={field === sortBy ? "page" : undefined}
                >
                  Sort by {label}
                </a>
              );
            })}
          </nav>
          <AdminDataTable
            caption="Product variant sales by currency"
            rows={report.items}
            getRowId={(row) => `${row.variantId}:${row.currency}`}
            columns={[
              {
                id: "product",
                label: "Product",
                render: (row) => (
                  <>
                    <span>{row.productTitle}</span>
                    <span>{row.sku ?? "No current SKU"}</span>
                  </>
                ),
              },
              { id: "currency", label: "Currency", render: (row) => row.currency },
              { id: "itemsSold", label: "Units sold", render: (row) => row.itemsSold },
              {
                id: "netSales",
                label: "Net sales",
                render: (row) => formatMoney({ amount: row.netSales, currency: row.currency }),
              },
              { id: "orders", label: "Orders", render: (row) => row.orders },
            ]}
          />
          {report.items.length === 0 ? (
            <p role="status">No product variants match this report and its active filters.</p>
          ) : null}
          {report.nextCursor ? (
            <a
              href={`${adminPath("/product-sales-report")}?${new URLSearchParams({
                startDate: report.startDate,
                endDate: report.endDate,
                cursor: report.nextCursor,
                sortBy,
                ...(search.direction ? { direction: search.direction } : null),
                ...(search.productId ? { productId: search.productId } : null),
                ...(query ? { q: query } : null),
              })}`}
            >
              Next page
            </a>
          ) : null}
          <p>
            This bounded report shows variant rows and attributes refunds to the original order
            placement date. It does not provide WooCommerce product-level rollups, category views,
            refund-date adjustments, comparisons, or historical catalog snapshots. CSV exports are
            capped at 5,000 matching variant rows and retain its date and completeness metadata.
          </p>
        </>
      ) : (
        <p role="status">Choose a date range to run the product sales report.</p>
      )}
    </main>
  );

  return canRead ? <AdminShell>{content}</AdminShell> : content;
}
