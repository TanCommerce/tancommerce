import { hasPermission } from "@tanstack/cms-core";
import { AdminShell } from "@tanstack/cms-ui-react/primitives";
import { createFileRoute } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { formatMoney } from "tancommerce/money";
import { z } from "zod";
import { AdminDataTable } from "../admin-data-table.tsx";
import { cmsCheckoutRequest } from "../checkout-host.ts";
import { privateHeaders } from "../checkout-client.ts";
import "../admin-commerce.css";

const reportSortFields = ["category", "products", "itemsSold", "netSales", "orders"] as const;
const searchSchema = z.object({
  startDate: z.iso.date().optional(),
  endDate: z.iso.date().optional(),
  q: z.string().trim().max(100).optional(),
  categoryId: z.string().min(1).max(256).optional(),
  cursor: z
    .string()
    .regex(/^(0|[1-9]\d{0,14})$/)
    .optional(),
  sortBy: z.enum(reportSortFields).optional(),
  direction: z.enum(["asc", "desc"]).optional(),
});
const categorySalesReportSchema = z.object({
  startDate: z.iso.date(),
  endDate: z.iso.date(),
  timeZone: z.string().min(1),
  dateBasis: z.literal("order_placement"),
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
      categoryId: z.string().min(1),
      categoryName: z.string().min(1),
      currency: z.string().regex(/^[A-Z]{3}$/),
      products: z.int().nonnegative(),
      itemsSold: z.int().nonnegative(),
      netSales: z.int().nonnegative(),
      orders: z.int().nonnegative(),
    }),
  ),
  nextCursor: z.string().nullable(),
});
type CategorySalesReport = z.infer<typeof categorySalesReportSchema>;
type SortBy = (typeof reportSortFields)[number];
type Direction = "asc" | "desc";

async function loadCategorySalesReport(
  request: Request,
  input: {
    startDate?: string;
    endDate?: string;
    q?: string;
    categoryId?: string;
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
    const response = await cmsCheckoutRequest(request, "tancommerceGetCategorySalesReport", {
      startDate: input.startDate,
      endDate: input.endDate,
      ...(input.q ? { search: input.q } : null),
      ...(input.categoryId ? { categoryId: input.categoryId } : null),
      ...(input.cursor ? { cursor: input.cursor } : null),
      sortBy: input.sortBy,
      ...(input.direction ? { direction: input.direction } : null),
      limit: 20,
    });
    if (!response.ok) {
      return { report: null, reportUnavailable: true };
    }
    const body: unknown = await response.json();
    const parsed = z.object({ result: categorySalesReportSchema }).safeParse(body);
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
    loadCategorySalesReport(getRequest(), {
      ...data,
      sortBy: data.sortBy ?? "itemsSold",
    }),
  );

function reportHref(input: {
  startDate?: string;
  endDate?: string;
  q?: string;
  categoryId?: string;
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
  if (input.q) {
    params.set("q", input.q);
  }
  if (input.categoryId) {
    params.set("categoryId", input.categoryId);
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
  const canRead =
    (session.isAdmin || session.role === "editor") &&
    !session.agent &&
    !session.scope?.apiKeyId &&
    !session.scope?.collections &&
    hasPermission(session, "content.read");
  const report: CategorySalesReport | null = result.report;
  const query = search.q?.trim() || undefined;
  const sortBy = search.sortBy ?? "itemsSold";
  const content = (
    <main className="cms-commerce-admin">
      <h1>Category sales report</h1>
      <p>
        Paid product units and tax-exclusive net sales grouped by product category and currency,
        using store-local order placement dates. Products assigned to more than one category appear
        in each category, and child-category sales roll up to parents.
      </p>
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
        <label htmlFor="category-sales-search">Search categories</label>
        <input id="category-sales-search" name="q" type="search" defaultValue={query} />
        {search.categoryId ? (
          <input type="hidden" name="categoryId" value={search.categoryId} />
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
          {!report.complete ? (
            <p role="alert">
              This report is incomplete. {report.ordersMissingSalesSnapshot} order
              {report.ordersMissingSalesSnapshot === 1 ? " is" : "s are"} missing a complete saved
              product pricing breakdown, and {report.ordersMissingRefundAllocation} order
              {report.ordersMissingRefundAllocation === 1 ? " has" : "s have"} refunds that cannot
              be allocated to categories safely.
            </p>
          ) : null}
          {search.categoryId ? (
            <p>
              Showing one selected category.{" "}
              <a
                href={reportHref({
                  startDate: report.startDate,
                  endDate: report.endDate,
                  q: query,
                  sortBy,
                  direction: search.direction ?? (sortBy === "category" ? "asc" : "desc"),
                })}
              >
                Show all matching categories
              </a>
            </p>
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
                    q: query,
                    categoryId: search.categoryId,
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
                  <a
                    href={reportHref({
                      startDate: report.startDate,
                      endDate: report.endDate,
                      q: query,
                      categoryId: row.categoryId,
                      sortBy,
                      direction: search.direction ?? (sortBy === "category" ? "asc" : "desc"),
                    })}
                  >
                    {row.categoryName}
                  </a>
                ),
              },
              { id: "currency", label: "Currency", render: (row) => row.currency },
              { id: "products", label: "Products", render: (row) => row.products },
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
            <p role="status">No product categories match this report and search.</p>
          ) : null}
          {report.nextCursor ? (
            <a
              href={`/admin/category-sales-report?${new URLSearchParams({
                startDate: report.startDate,
                endDate: report.endDate,
                cursor: report.nextCursor,
                sortBy,
                ...(search.direction ? { direction: search.direction } : null),
                ...(query ? { q: query } : null),
                ...(search.categoryId ? { categoryId: search.categoryId } : null),
              })}`}
            >
              Next page
            </a>
          ) : null}
          <p>
            This bounded report attributes refunded units and net amounts to original order
            placement dates when the saved refund ledger includes item allocations. It does not
            provide date-paid filtering, refund-date adjustments, category comparison charts, CSV
            exports, or historical catalog snapshots for categories that have since been deleted or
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
