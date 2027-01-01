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
const customerOrdersReportSchema = z.object({
  startDate: z.iso.date(),
  endDate: z.iso.date(),
  timeZone: z.string().min(1),
  dateBasis: z.literal("order_placement"),
  eligibleOrderStatuses: z.array(z.enum(["on-hold", "processing", "fulfilled"])),
  ordersIncluded: z.int().nonnegative(),
  uniqueEmailAddresses: z.int().nonnegative(),
  ordersWithEmail: z.int().nonnegative(),
  byShopperKind: z.object({
    accountOrders: z.int().nonnegative(),
    guestOrders: z.int().nonnegative(),
    unclassifiedOrders: z.int().nonnegative(),
  }),
  byDate: z.array(
    z.object({
      date: z.iso.date(),
      accountOrders: z.int().nonnegative(),
      guestOrders: z.int().nonnegative(),
      unclassifiedOrders: z.int().nonnegative(),
      ordersWithEmail: z.int().nonnegative(),
      uniqueEmailAddresses: z.int().nonnegative(),
    }),
  ),
  complete: z.boolean(),
});
type CustomerOrdersReport = z.infer<typeof customerOrdersReportSchema>;

async function loadCustomerOrdersReport(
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
    const response = await cmsCheckoutRequest(request, "tancommerceGetCustomerOrdersReport", {
      startDate: input.startDate,
      endDate: input.endDate,
    });
    if (!response.ok) {
      return { report: null, reportUnavailable: true };
    }
    const body: unknown = await response.json();
    const parsed = z.object({ result: customerOrdersReportSchema }).safeParse(body);
    return parsed.success
      ? { report: parsed.data.result, reportUnavailable: false }
      : { report: null, reportUnavailable: true };
  } catch {
    return { report: null, reportUnavailable: true };
  }
}

const load = createServerFn({ method: "GET" })
  .validator(searchSchema)
  .handler(async ({ data }) => loadCustomerOrdersReport(getRequest(), data));

export const Route = createFileRoute("/admin/customer-orders-report")({
  validateSearch: searchSchema,
  loaderDeps: ({ search }) => search,
  loader: ({ deps }) => load({ data: deps }),
  headers: () => privateHeaders,
  head: () => ({ meta: [{ title: "Customer orders report · Admin" }] }),
  component: CustomerOrdersReportScreen,
});

function CustomerOrdersReportScreen() {
  const result = Route.useLoaderData();
  const search = Route.useSearch();
  const { session } = Route.useRouteContext();
  const canRead =
    (session.isAdmin || session.role === "editor") &&
    !session.agent &&
    !session.scope?.apiKeyId &&
    !session.scope?.collections &&
    hasPermission(session, "content.read");
  const report: CustomerOrdersReport | null = result.report;
  const content = (
    <main className="cms-commerce-admin">
      <h1>Customer orders report</h1>
      <p>
        Orders are grouped by the guest or account checkout classification saved on the order. The
        report uses each order’s store-local placement date.
      </p>
      <form method="get" action="/admin/customer-orders-report" role="search">
        <label htmlFor="customer-orders-start-date">From date</label>
        <input
          id="customer-orders-start-date"
          type="date"
          name="startDate"
          required
          defaultValue={search.startDate}
        />
        <label htmlFor="customer-orders-end-date">Through date</label>
        <input
          id="customer-orders-end-date"
          type="date"
          name="endDate"
          required
          defaultValue={search.endDate}
        />
        <button type="submit">Run customer orders report</button>
      </form>
      {result.reportUnavailable ? (
        <p role="alert">Customer orders report is unavailable. Check the dates and staff access.</p>
      ) : report ? (
        <>
          <p>
            {report.ordersIncluded} eligible orders from {report.startDate} through {report.endDate}{" "}
            ({report.timeZone}). Dates use order placement time.
          </p>
          <ul aria-label="Customer order totals">
            <li>Account orders: {report.byShopperKind.accountOrders}</li>
            <li>Guest orders: {report.byShopperKind.guestOrders}</li>
            <li>Unclassified orders: {report.byShopperKind.unclassifiedOrders}</li>
            <li>Distinct checkout email addresses: {report.uniqueEmailAddresses}</li>
            <li>Orders with a valid checkout email: {report.ordersWithEmail}</li>
          </ul>
          {!report.complete ? (
            <p role="alert">
              This report is incomplete. {report.byShopperKind.unclassifiedOrders} eligible order
              {report.byShopperKind.unclassifiedOrders === 1 ? " has" : "s have"} no recognized
              guest or account classification.
            </p>
          ) : null}
          <AdminDataTable
            caption="Customer order counts by store-local date"
            rows={report.byDate}
            getRowId={(row) => row.date}
            columns={[
              { id: "date", label: "Date", render: (row) => row.date },
              { id: "accountOrders", label: "Account orders", render: (row) => row.accountOrders },
              { id: "guestOrders", label: "Guest orders", render: (row) => row.guestOrders },
              {
                id: "ordersWithEmail",
                label: "Orders with email",
                render: (row) => row.ordersWithEmail,
              },
              {
                id: "uniqueEmailAddresses",
                label: "Distinct email addresses",
                render: (row) => row.uniqueEmailAddresses,
              },
              {
                id: "unclassifiedOrders",
                label: "Unclassified orders",
                render: (row) => row.unclassifiedOrders,
              },
            ]}
          />
          {report.byDate.length === 0 ? (
            <p role="status">No eligible orders were found for these dates.</p>
          ) : null}
          <p>
            TanCommerce maps WooCommerce completed orders to fulfilled, and keeps processing and
            on-hold orders. Paid-but-not-fulfilled, cancelled, refunded, and pending orders are
            excluded. This aggregate does not identify unique customers, list customer profiles,
            count registrations, or export customer data. Older orders without a recognized saved
            checkout classification make the result incomplete.
          </p>
        </>
      ) : (
        <p role="status">Choose a date range to run the customer orders report.</p>
      )}
    </main>
  );

  return canRead ? <AdminShell>{content}</AdminShell> : content;
}
