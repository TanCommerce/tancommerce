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
  customers: z.array(customerSchema),
  customerCount: z.int().nonnegative(),
});
type CustomersReport = z.infer<typeof reportSchema>;

async function loadCustomersReport(
  request: Request,
  input: { startDate?: string; endDate?: string },
) {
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
        <button type="submit">Run customers report</button>
      </form>
      {result.reportUnavailable ? (
        <p role="alert">Customers report is unavailable. Check the dates and staff access.</p>
      ) : report ? (
        <>
          <p>
            {report.customerCount} email-based customer rows from {report.startDate} through{" "}
            {report.endDate} ({report.timeZone}).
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
