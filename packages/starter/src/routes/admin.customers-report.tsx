import { hasPermission } from "@tanstack/cms-core";
import { AdminShell } from "@tanstack/cms-ui-react/primitives";
import { createFileRoute } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";
import { AdminDataTable } from "../admin-data-table.tsx";
import { cmsCheckoutRequest } from "../checkout-host.ts";
import { privateHeaders } from "../checkout-client.ts";
import "../admin-commerce.css";

const searchSchema = z.object({
  startDate: z.iso.date().optional(),
  endDate: z.iso.date().optional(),
  search: z.string().max(254).optional(),
  sortBy: z.enum(["email", "orderCount", "totalSpend", "firstOrderAt", "lastOrderAt"]).optional(),
  direction: z.enum(["asc", "desc"]).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  cursor: z
    .string()
    .regex(/^\d{1,16}$/)
    .optional(),
});
const customerSchema = z.object({
  email: z.email().max(254),
  currency: z.string().regex(/^[A-Z]{3}$/),
  orderCount: z.int().positive(),
  totalSpend: z.int().nonnegative().safe(),
  averageOrderValue: z.int().nonnegative().safe(),
  firstOrderAt: z.iso.date(),
  lastOrderAt: z.iso.date(),
});
const reportSchema = z.object({
  startDate: z.iso.date(),
  endDate: z.iso.date(),
  timeZone: z.string().min(1),
  identityBasis: z.literal("normalized_order_email"),
  spendBasis: z.literal("order_amount_less_recorded_refunds"),
  search: z.string(),
  sortBy: z.enum(["email", "orderCount", "totalSpend", "firstOrderAt", "lastOrderAt"]),
  direction: z.enum(["asc", "desc"]),
  limit: z.int().positive().max(100),
  nextCursor: z
    .string()
    .regex(/^\d{1,16}$/)
    .nullable(),
  customers: z.array(customerSchema),
  customerCount: z.int().nonnegative(),
});
type CustomersReport = z.infer<typeof reportSchema>;

async function loadCustomersReport(request: Request, input: z.infer<typeof searchSchema>) {
  if (!input.startDate && !input.endDate) {
    return { report: null, reportUnavailable: false };
  }
  if (!input.startDate || !input.endDate) {
    return { report: null, reportUnavailable: true };
  }
  try {
    const response = await cmsCheckoutRequest(request, "tancommerceGetCustomersReport", {
      startDate: input.startDate,
      endDate: input.endDate,
      search: input.search,
      sortBy: input.sortBy,
      direction: input.direction,
      limit: input.limit,
      cursor: input.cursor,
    });
    if (!response.ok) {
      return { report: null, reportUnavailable: true };
    }
    const parsed = z.object({ result: reportSchema }).safeParse(await response.json());
    return parsed.success
      ? { report: parsed.data.result, reportUnavailable: false }
      : { report: null, reportUnavailable: true };
  } catch {
    return { report: null, reportUnavailable: true };
  }
}

const load = createServerFn({ method: "GET" })
  .validator(searchSchema)
  .handler(async ({ data }) => loadCustomersReport(getRequest(), data));

export const Route = createFileRoute("/admin/customers-report")({
  validateSearch: searchSchema,
  loaderDeps: ({ search }) => search,
  loader: ({ deps }) => load({ data: deps }),
  headers: () => privateHeaders,
  head: () => ({ meta: [{ title: "Customers report · Admin" }] }),
  component: CustomersReportScreen,
});

function formatMoney(amount: number, currency: string) {
  try {
    const fractionDigits =
      new Intl.NumberFormat("en", {
        style: "currency",
        currency,
      }).resolvedOptions().maximumFractionDigits ?? 2;
    return new Intl.NumberFormat("en", {
      style: "currency",
      currency,
      maximumFractionDigits: fractionDigits,
    }).format(amount / 10 ** fractionDigits);
  } catch {
    return `${currency} ${amount} minor units`;
  }
}

function CustomersReportScreen() {
  const result = Route.useLoaderData();
  const search = Route.useSearch();
  const { session } = Route.useRouteContext();
  const canRead =
    (session.isAdmin || session.role === "editor") &&
    !session.agent &&
    !session.scope?.apiKeyId &&
    !session.scope?.collections &&
    hasPermission(session, "content.read");
  const report: CustomersReport | null = result.report;
  const content = (
    <main className="cms-commerce-admin">
      <h1>Customers report</h1>
      <p>
        Customer rows group orders by the trimmed, case-folded email saved on each order. Totals are
        separated by currency and subtract recorded refunds. Profiles and account identities are not
        inferred from email addresses.
      </p>
      <form method="get" action="/admin/customers-report" role="search">
        <label htmlFor="customers-start-date">From date</label>
        <input
          id="customers-start-date"
          type="date"
          name="startDate"
          required
          defaultValue={search.startDate}
        />
        <label htmlFor="customers-end-date">Through date</label>
        <input
          id="customers-end-date"
          type="date"
          name="endDate"
          required
          defaultValue={search.endDate}
        />
        <label htmlFor="customers-search">Email contains</label>
        <input
          id="customers-search"
          type="search"
          name="search"
          maxLength={254}
          defaultValue={search.search}
        />
        <label htmlFor="customers-sort-by">Sort by</label>
        <select id="customers-sort-by" name="sortBy" defaultValue={search.sortBy ?? "email"}>
          <option value="email">Email</option>
          <option value="orderCount">Order count</option>
          <option value="totalSpend">Net spend</option>
          <option value="firstOrderAt">First order</option>
          <option value="lastOrderAt">Last order</option>
        </select>
        <label htmlFor="customers-sort-direction">Direction</label>
        <select
          id="customers-sort-direction"
          name="direction"
          defaultValue={search.direction ?? "asc"}
        >
          <option value="asc">Ascending</option>
          <option value="desc">Descending</option>
        </select>
        <label htmlFor="customers-limit">Rows per page</label>
        <select id="customers-limit" name="limit" defaultValue={search.limit ?? 50}>
          <option value="25">25</option>
          <option value="50">50</option>
          <option value="100">100</option>
        </select>
        <button type="submit">Run customers report</button>
      </form>
      {result.reportUnavailable ? (
        <p role="alert">Customers report is unavailable. Check the dates and staff access.</p>
      ) : report ? (
        <>
          <p>
            Showing {report.customers.length} of {report.customerCount} email-based customer rows
            from {report.startDate} through {report.endDate} ({report.timeZone}).
          </p>
          <AdminDataTable
            caption="Customer order and spend totals by currency"
            rows={report.customers}
            getRowId={(row) => `${row.email}:${row.currency}`}
            columns={[
              { id: "email", label: "Order email", render: (row) => row.email },
              { id: "currency", label: "Currency", render: (row) => row.currency },
              { id: "orderCount", label: "Orders", render: (row) => row.orderCount },
              {
                id: "totalSpend",
                label: "Net spend",
                render: (row) => formatMoney(row.totalSpend, row.currency),
              },
              {
                id: "averageOrderValue",
                label: "Average order value",
                render: (row) => formatMoney(row.averageOrderValue, row.currency),
              },
              { id: "firstOrderAt", label: "First order", render: (row) => row.firstOrderAt },
              { id: "lastOrderAt", label: "Last order", render: (row) => row.lastOrderAt },
            ]}
          />
          {report.customers.length === 0 ? (
            <p role="status">No eligible orders with valid email addresses were found.</p>
          ) : null}
          {report.nextCursor ? (
            <form method="get" action="/admin/customers-report">
              <input type="hidden" name="startDate" value={report.startDate} />
              <input type="hidden" name="endDate" value={report.endDate} />
              <input type="hidden" name="search" value={report.search} />
              <input type="hidden" name="sortBy" value={report.sortBy} />
              <input type="hidden" name="direction" value={report.direction} />
              <input type="hidden" name="limit" value={report.limit} />
              <input type="hidden" name="cursor" value={report.nextCursor} />
              <button type="submit">Next customer page</button>
            </form>
          ) : null}
          <p>
            This report does not include registration dates, roles, customer profile location, or
            email-less orders. It is a date-bounded order snapshot, not a complete WooCommerce
            Customers report or a canonical customer directory.
          </p>
        </>
      ) : (
        <p role="status">Choose a date range to run the customers report.</p>
      )}
    </main>
  );
  return canRead ? <AdminShell>{content}</AdminShell> : content;
}
