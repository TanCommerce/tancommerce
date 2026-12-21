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

const reportSortFields = ["couponCode", "orders", "amountDiscounted"] as const;
const couponComparisonMaxCodes = 100;

function parseComparisonCodes(value?: string) {
  return (value ?? "")
    .split(/\r?\n/)
    .map((code) => code.trim())
    .filter(Boolean);
}

const searchSchema = z
  .object({
    startDate: z.iso.date().optional(),
    endDate: z.iso.date().optional(),
    q: z.string().trim().max(100).optional(),
    couponCode: z.string().trim().min(1).max(64).optional(),
    compareCodes: z.string().max(6499).optional(),
    cursor: z
      .string()
      .regex(/^(0|[1-9]\d{0,14})$/)
      .optional(),
    sortBy: z.enum(reportSortFields).optional(),
    direction: z.enum(["asc", "desc"]).optional(),
  })
  .superRefine(({ compareCodes }, context) => {
    const codes = parseComparisonCodes(compareCodes);
    if (codes.length > couponComparisonMaxCodes) {
      context.addIssue({
        code: "custom",
        message: `Compare up to ${couponComparisonMaxCodes} coupon codes.`,
        path: ["compareCodes"],
      });
    }
    if (new Set(codes.map((code) => code.toLocaleUpperCase("en-US"))).size !== codes.length) {
      context.addIssue({
        code: "custom",
        message: "Each coupon code can appear only once in a comparison.",
        path: ["compareCodes"],
      });
    }
    if (codes.some((code) => code.length > 64)) {
      context.addIssue({
        code: "custom",
        message: "Coupon codes can contain at most 64 characters.",
        path: ["compareCodes"],
      });
    }
  });
const couponSalesReportSchema = z.object({
  startDate: z.iso.date(),
  endDate: z.iso.date(),
  timeZone: z.string().min(1),
  dateBasis: z.literal("order_placement"),
  ordersIncluded: z.int().nonnegative(),
  ordersMissingCouponSnapshot: z.int().nonnegative(),
  complete: z.boolean(),
  totalsByCurrency: z.array(
    z.object({
      currency: z.string().regex(/^[A-Z]{3}$/),
      discountedOrders: z.int().nonnegative(),
      amountDiscounted: z.int().nonnegative(),
    }),
  ),
  items: z.array(
    z.object({
      couponCode: z.string().min(1),
      currency: z.string().regex(/^[A-Z]{3}$/),
      orders: z.int().nonnegative(),
      amountDiscounted: z.int().nonnegative(),
    }),
  ),
  nextCursor: z.string().nullable(),
});
type CouponSalesReport = z.infer<typeof couponSalesReportSchema>;
type SortBy = (typeof reportSortFields)[number];
type Direction = "asc" | "desc";

async function loadCouponSalesReport(
  request: Request,
  input: {
    startDate?: string;
    endDate?: string;
    q?: string;
    couponCode?: string;
    compareCodes?: string;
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
    const compareCodes = parseComparisonCodes(input.compareCodes);
    const response = await cmsCheckoutRequest(request, "tancommerceGetCouponSalesReport", {
      startDate: input.startDate,
      endDate: input.endDate,
      ...(input.q ? { search: input.q } : null),
      ...(compareCodes.length > 0
        ? { couponCodes: compareCodes }
        : input.couponCode
          ? { couponCode: input.couponCode }
          : null),
      ...(input.cursor ? { cursor: input.cursor } : null),
      sortBy: input.sortBy,
      ...(input.direction ? { direction: input.direction } : null),
      limit: 20,
    });
    if (!response.ok) {
      return { report: null, reportUnavailable: true };
    }
    const body: unknown = await response.json();
    const parsed = z.object({ result: couponSalesReportSchema }).safeParse(body);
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
    loadCouponSalesReport(getRequest(), {
      ...data,
      sortBy: data.sortBy ?? "amountDiscounted",
    }),
  );

function reportHref(input: {
  startDate?: string;
  endDate?: string;
  q?: string;
  couponCode?: string;
  compareCodes?: string;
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
  if (input.couponCode) {
    params.set("couponCode", input.couponCode);
  }
  if (input.compareCodes) {
    params.set("compareCodes", input.compareCodes);
  }
  return `/admin/coupon-sales-report?${params}`;
}

export const Route = createFileRoute("/admin/coupon-sales-report")({
  validateSearch: searchSchema,
  loaderDeps: ({ search }) => search,
  loader: ({ deps }) => load({ data: { ...deps, sortBy: deps.sortBy ?? "amountDiscounted" } }),
  headers: () => privateHeaders,
  head: () => ({ meta: [{ title: "Coupon sales report · Admin" }] }),
  component: CouponSalesReportScreen,
});

function CouponSalesReportScreen() {
  const result = Route.useLoaderData();
  const search = Route.useSearch();
  const { session } = Route.useRouteContext();
  const canRead =
    (session.isAdmin || session.role === "editor") &&
    !session.agent &&
    !session.scope?.apiKeyId &&
    !session.scope?.collections &&
    hasPermission(session, "content.read");
  const report: CouponSalesReport | null = result.report;
  const query = search.q?.trim() || undefined;
  const comparisonCodes = parseComparisonCodes(search.compareCodes);
  const sortBy = search.sortBy ?? "amountDiscounted";
  const direction = search.direction ?? (sortBy === "couponCode" ? "asc" : "desc");
  const content = (
    <main className="cms-commerce-admin">
      <h1>Coupon sales report</h1>
      <p>
        Applied coupons and accepted discount amounts grouped by saved coupon code and currency. The
        date range uses each paid order’s store-local placement date.
      </p>
      <form method="get" action="/admin/coupon-sales-report" role="search">
        <label htmlFor="coupon-sales-start-date">From date</label>
        <input
          id="coupon-sales-start-date"
          type="date"
          name="startDate"
          required
          defaultValue={search.startDate}
        />
        <label htmlFor="coupon-sales-end-date">Through date</label>
        <input
          id="coupon-sales-end-date"
          type="date"
          name="endDate"
          required
          defaultValue={search.endDate}
        />
        <label htmlFor="coupon-sales-search">Search coupon codes</label>
        <input id="coupon-sales-search" name="q" type="search" defaultValue={query} />
        <label htmlFor="coupon-sales-compare-codes">Compare coupon codes, one per line</label>
        <textarea
          id="coupon-sales-compare-codes"
          name="compareCodes"
          rows={3}
          maxLength={6499}
          defaultValue={search.compareCodes}
          aria-describedby="coupon-sales-compare-help"
        />
        <p id="coupon-sales-compare-help">
          Compare up to {couponComparisonMaxCodes} distinct codes. Whole-store totals remain
          unchanged.
        </p>
        {search.couponCode && comparisonCodes.length === 0 ? (
          <input type="hidden" name="couponCode" value={search.couponCode} />
        ) : null}
        <button type="submit">Run coupon sales report</button>
      </form>
      {result.reportUnavailable ? (
        <p role="alert">Coupon sales report is unavailable. Check the dates and staff access.</p>
      ) : report ? (
        <>
          <p>
            {report.ordersIncluded} eligible orders from {report.startDate} through {report.endDate}{" "}
            ({report.timeZone}). Dates use order placement time.
          </p>
          {!report.complete ? (
            <p role="alert">
              This report is incomplete. Coupon snapshots are unavailable or cannot be reconciled
              for {report.ordersMissingCouponSnapshot} eligible order
              {report.ordersMissingCouponSnapshot === 1 ? "" : "s"}.
            </p>
          ) : null}
          {comparisonCodes.length > 0 ? (
            <p>
              Comparing {comparisonCodes.length} selected coupon code
              {comparisonCodes.length === 1 ? "" : "s"}.{" "}
              <a
                href={reportHref({
                  startDate: report.startDate,
                  endDate: report.endDate,
                  q: query,
                  sortBy,
                  direction,
                })}
              >
                Show all matching coupons
              </a>
            </p>
          ) : search.couponCode ? (
            <p>
              Showing one coupon code.{" "}
              <a
                href={reportHref({
                  startDate: report.startDate,
                  endDate: report.endDate,
                  q: query,
                  sortBy,
                  direction,
                })}
              >
                Show all matching coupons
              </a>
            </p>
          ) : null}
          <h2>Whole-store totals by currency</h2>
          <p>
            Totals cover the full date range and are not narrowed by code search or coupon
            selection.
          </p>
          {report.totalsByCurrency.length > 0 ? (
            <ul aria-label="Coupon sales totals by currency">
              {report.totalsByCurrency.map(({ currency, discountedOrders, amountDiscounted }) => (
                <li key={currency}>
                  {currency}: {formatMoney({ amount: amountDiscounted, currency })} discounted
                  across {discountedOrders} {discountedOrders === 1 ? "order" : "orders"}
                </li>
              ))}
            </ul>
          ) : (
            <p role="status">No coupon usage was found for these dates.</p>
          )}
          <nav aria-label="Coupon sales report sorting">
            {reportSortFields.map((field) => {
              const defaultDirection = field === "couponCode" ? "asc" : "desc";
              const nextDirection =
                field === sortBy ? (direction === "asc" ? "desc" : "asc") : defaultDirection;
              const labels: Record<SortBy, string> = {
                couponCode: "Coupon code",
                orders: "Orders",
                amountDiscounted: "Amount discounted",
              };
              return (
                <a
                  key={field}
                  href={reportHref({
                    startDate: report.startDate,
                    endDate: report.endDate,
                    q: query,
                    couponCode: search.couponCode,
                    compareCodes: search.compareCodes,
                    sortBy: field,
                    direction: nextDirection,
                  })}
                  aria-current={field === sortBy ? "page" : undefined}
                >
                  Sort by {labels[field]}
                </a>
              );
            })}
          </nav>
          <AdminDataTable
            caption="Coupon sales by code and currency"
            rows={report.items}
            getRowId={(row) => `${row.couponCode}:${row.currency}`}
            columns={[
              {
                id: "couponCode",
                label: "Coupon code",
                render: (row) => (
                  <a
                    href={reportHref({
                      startDate: report.startDate,
                      endDate: report.endDate,
                      q: query,
                      couponCode: row.couponCode,
                      sortBy,
                      direction,
                    })}
                  >
                    {row.couponCode}
                  </a>
                ),
              },
              { id: "currency", label: "Currency", render: (row) => row.currency },
              { id: "orders", label: "Orders", render: (row) => row.orders },
              {
                id: "amountDiscounted",
                label: "Amount discounted",
                render: (row) =>
                  formatMoney({ amount: row.amountDiscounted, currency: row.currency }),
              },
            ]}
          />
          {report.items.length === 0 ? (
            <p role="status">No coupon codes match this report and search.</p>
          ) : null}
          {report.nextCursor ? (
            <a
              href={`/admin/coupon-sales-report?${new URLSearchParams({
                startDate: report.startDate,
                endDate: report.endDate,
                cursor: report.nextCursor,
                sortBy,
                direction,
                ...(query ? { q: query } : null),
                ...(comparisonCodes.length > 0
                  ? { compareCodes: search.compareCodes ?? "" }
                  : search.couponCode
                    ? { couponCode: search.couponCode }
                    : null),
              })}`}
            >
              Next page
            </a>
          ) : null}
          <p>
            Discount values are the original accepted coupon amounts saved with eligible orders.
            Refund-date coupon reversals, coupon creation metadata, comparative charts, and
            historical analytics imports are not included. Older orders without a reconcilable
            pricing snapshot are counted as incomplete instead of being treated as zero.
          </p>
        </>
      ) : (
        <p role="status">Choose a date range to run the coupon sales report.</p>
      )}
    </main>
  );

  return canRead ? <AdminShell>{content}</AdminShell> : content;
}
