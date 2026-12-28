import { adminPath, hasPermission } from "@tanstack/cms-core";
import { AdminShell } from "@tanstack/cms-ui-react/primitives";
import { createFileRoute } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";
import { AdminDataTable } from "../admin-data-table.tsx";
import { cmsCheckoutRequest } from "../checkout-host.ts";
import { privateHeaders } from "../checkout-client.ts";
import "../admin-commerce.css";

const filters = ["all", "low", "out", "most-stocked"] as const;
const searchSchema = z.object({
  filter: z.enum(filters).optional(),
  q: z.string().trim().max(100).optional(),
  cursor: z
    .string()
    .regex(/^(0|[1-9]\d{0,14})$/)
    .optional(),
});
const stockReportSchema = z.object({
  filter: z.enum(filters),
  lowStockThreshold: z.int().nonnegative().safe(),
  outOfStockThreshold: z.int().nonnegative().safe(),
  items: z.array(
    z.object({
      variantId: z.string().min(1),
      productId: z.string().min(1),
      stockProductId: z.string().min(1).optional(),
      productTitle: z.string().min(1),
      sku: z.string().min(1),
      quantity: z.int().nonnegative().safe(),
      lowStockThreshold: z.int().nonnegative().safe().optional(),
      stockStatus: z.enum(["in_stock", "out_of_stock", "on_backorder"]),
    }),
  ),
  nextCursor: z.string().nullable(),
});
type StockReport = z.infer<typeof stockReportSchema>;

async function loadStockReport(
  request: Request,
  input: { filter: (typeof filters)[number]; search?: string; cursor?: string },
) {
  try {
    const response = await cmsCheckoutRequest(request, "tancommerceGetStockReport", {
      ...input,
      limit: 20,
    });
    if (!response.ok) {
      return null;
    }
    const body: unknown = await response.json();
    const parsed = z.object({ result: stockReportSchema }).safeParse(body);
    return parsed.success ? parsed.data.result : null;
  } catch {
    return null;
  }
}

const load = createServerFn({ method: "GET" })
  .validator(searchSchema)
  .handler(async ({ data }) =>
    loadStockReport(getRequest(), {
      filter: data.filter ?? "all",
      search: data.q?.trim() || undefined,
      cursor: data.cursor,
    }),
  );

function reportHref(filter: (typeof filters)[number], search: string | undefined) {
  const params = new URLSearchParams({ filter });
  if (search) {
    params.set("q", search);
  }
  return `/admin/stock-report?${params}`;
}

function nextPageHref(
  filter: (typeof filters)[number],
  search: string | undefined,
  cursor: string,
) {
  const params = new URLSearchParams({ filter, cursor });
  if (search) {
    params.set("q", search);
  }
  return `/admin/stock-report?${params}`;
}

const labels: Record<StockReport["items"][number]["stockStatus"], string> = {
  in_stock: "In stock",
  out_of_stock: "Out of stock",
  on_backorder: "On backorder",
};

export const Route = createFileRoute("/admin/stock-report")({
  validateSearch: searchSchema,
  loaderDeps: ({ search }) => search,
  loader: ({ deps }) => load({ data: deps }),
  headers: () => privateHeaders,
  head: () => ({ meta: [{ title: "Stock report · Admin" }] }),
  component: StockReportScreen,
});

function StockReportScreen() {
  const report = Route.useLoaderData();
  const search = Route.useSearch();
  const { session } = Route.useRouteContext();
  const filter = search.filter ?? "all";
  const query = search.q?.trim() || undefined;
  const content = (
    <main className="cms-commerce-admin">
      <h1>Stock report</h1>
      <p>
        Current quantities for published variants with inventory tracking enabled. Low stock uses
        variant overrides first, then product overrides, then the store default.
      </p>
      <nav aria-label="Stock report filters">
        <a href={reportHref("all", query)} aria-current={filter === "all" ? "page" : undefined}>
          All tracked stock
        </a>
        <a href={reportHref("low", query)} aria-current={filter === "low" ? "page" : undefined}>
          Low stock
        </a>
        <a href={reportHref("out", query)} aria-current={filter === "out" ? "page" : undefined}>
          Out of stock
        </a>
        <a
          href={reportHref("most-stocked", query)}
          aria-current={filter === "most-stocked" ? "page" : undefined}
        >
          Most stocked
        </a>
      </nav>
      <form method="get" action="/admin/stock-report" role="search">
        <input type="hidden" name="filter" value={filter} />
        <label htmlFor="stock-report-search">Search product title or SKU</label>
        <input
          id="stock-report-search"
          name="q"
          type="search"
          maxLength={100}
          defaultValue={query ?? ""}
        />
        <button type="submit">Search stock</button>
      </form>
      {report ? (
        <>
          <p>
            Default low-stock threshold: {report.lowStockThreshold} units. Out of stock at or below{" "}
            {report.outOfStockThreshold} units.
          </p>
          <AdminDataTable
            caption="Tracked product stock"
            rows={report.items}
            getRowId={(row) => row.variantId}
            columns={[
              { id: "product", label: "Product", render: (row) => row.productTitle },
              { id: "sku", label: "SKU", render: (row) => row.sku },
              {
                id: "quantity",
                label: "Units in stock",
                render: (row) => (row.stockProductId ? `${row.quantity} shared` : row.quantity),
              },
              {
                id: "low-stock-threshold",
                label: "Low-stock threshold",
                render: (row) => row.lowStockThreshold ?? report.lowStockThreshold,
              },
              {
                id: "status",
                label: "Stock status",
                render: (row) => labels[row.stockStatus],
              },
              {
                id: "actions",
                label: "Actions",
                render: (row) => (
                  <a
                    href={adminPath(
                      row.stockProductId
                        ? `/edit/product/${encodeURIComponent(row.stockProductId)}`
                        : `/edit/product_variant/${encodeURIComponent(row.variantId)}`,
                    )}
                    aria-label={`Edit ${row.productTitle} ${row.stockProductId ? "shared stock" : "variant"}`}
                  >
                    Edit
                  </a>
                ),
              },
            ]}
          />
          {report.nextCursor ? (
            <nav aria-label="Stock report pages">
              {search.cursor ? <a href={reportHref(filter, query)}>First page</a> : null}
              <a href={nextPageHref(filter, query, report.nextCursor)}>Next page</a>
            </nav>
          ) : null}
          {report.items.length === 0 ? <p role="status">No stock rows match this report.</p> : null}
        </>
      ) : (
        <p role="status">Stock report is unavailable. Check staff access and reload.</p>
      )}
    </main>
  );

  return hasPermission(session, "content.read") ? <AdminShell>{content}</AdminShell> : content;
}
