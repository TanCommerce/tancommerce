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
import { orderProfitReportCsv } from "../order-profit-report-csv.ts";
import "../admin-commerce.css";

const searchSchema = z.object({
  startDate: z.iso.date().optional(),
  endDate: z.iso.date().optional(),
});
const amount = z.int().safe().nullable();
const reportSchema = z.object({
  startDate: z.iso.date(),
  endDate: z.iso.date(),
  timeZone: z.string().min(1),
  dateBasis: z.literal("order_placement"),
  refundAttribution: z.literal("original_order_placement"),
  complete: z.boolean(),
  totalsByCurrency: z.array(
    z.object({
      currency: z.string().regex(/^[A-Z]{3}$/),
      orders: z.int().nonnegative(),
      ordersMissingSales: z.int().nonnegative(),
      ordersMissingCost: z.int().nonnegative(),
      netSales: amount,
      costOfGoods: amount,
      grossProfit: amount,
    }),
  ),
});

async function loadReport(request: Request, input: z.infer<typeof searchSchema>) {
  if (!input.startDate && !input.endDate) {
    return { report: null, reportUnavailable: false };
  }
  if (!input.startDate || !input.endDate || input.startDate > input.endDate) {
    return { report: null, reportUnavailable: true };
  }
  try {
    const response = await cmsCheckoutRequest(request, "tancommerceGetOrderProfitReport", input);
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
  .handler(async ({ data }) => loadReport(getRequest(), data));

export const Route = createFileRoute("/admin/order-profit-report")({
  validateSearch: searchSchema,
  loaderDeps: ({ search }) => search,
  loader: ({ deps }) => load({ data: deps }),
  headers: () => privateHeaders,
  head: () => ({ meta: [{ title: "Order profit report · Admin" }] }),
  component: OrderProfitReportScreen,
});

function displayAmount(value: number | null, currency: string) {
  return value === null ? "Unavailable" : formatMoney({ amount: value, currency });
}

function OrderProfitReportScreen() {
  const { report, reportUnavailable } = Route.useLoaderData();
  const search = Route.useSearch();
  const { session } = Route.useRouteContext();
  const canRead =
    (session.isAdmin || session.role === "editor") &&
    !session.agent &&
    !session.scope?.apiKeyId &&
    !session.scope?.collections &&
    hasPermission(session, "content.read");
  const content = (
    <main className="cms-commerce-admin">
      <h1>Order profit report</h1>
      <p>
        Product net sales and saved costs after allocated item refunds, grouped by currency.
        Shipping, taxes, fees and marketplace seller accounting are excluded. Refunds are attributed
        to the original order placement date.
      </p>
      <form method="get" action="/admin/order-profit-report" role="search">
        <label htmlFor="profit-start">From date</label>
        <input
          id="profit-start"
          type="date"
          name="startDate"
          required
          defaultValue={search.startDate}
        />
        <label htmlFor="profit-end">Through date</label>
        <input id="profit-end" type="date" name="endDate" required defaultValue={search.endDate} />
        <button type="submit">Run profit report</button>
      </form>
      {reportUnavailable ? (
        <p role="alert">
          Profit report is unavailable for these dates. Check staff access and reload.
        </p>
      ) : report ? (
        <>
          <p>
            Orders placed from {report.startDate} through {report.endDate} ({report.timeZone}).
          </p>
          {!report.complete && (
            <p role="alert">
              The report is incomplete. Some orders lack verifiable sales, saved costs or refund
              allocations. Unavailable amounts are shown explicitly.
            </p>
          )}
          {report.totalsByCurrency.length > 0 && (
            <p>
              <a
                download="order-profit-report.csv"
                href={`data:text/csv;charset=utf-8,${encodeURIComponent(orderProfitReportCsv(report))}`}
              >
                Download report CSV
              </a>
            </p>
          )}
          <AdminDataTable
            caption="Product profit by currency"
            rows={report.totalsByCurrency}
            getRowId={(row) => row.currency}
            columns={[
              { id: "currency", label: "Currency", render: (row) => row.currency },
              { id: "orders", label: "Orders", render: (row) => row.orders },
              {
                id: "sales",
                label: "Net sales",
                render: (row) => displayAmount(row.netSales, row.currency),
              },
              {
                id: "cost",
                label: "Cost of goods",
                render: (row) => displayAmount(row.costOfGoods, row.currency),
              },
              {
                id: "profit",
                label: "Gross profit",
                render: (row) => displayAmount(row.grossProfit, row.currency),
              },
              {
                id: "missing-sales",
                label: "Orders missing sales",
                render: (row) => row.ordersMissingSales,
              },
              {
                id: "missing-cost",
                label: "Orders missing costs",
                render: (row) => row.ordersMissingCost,
              },
            ]}
          />
          {!report.totalsByCurrency.length && <p role="status">No eligible orders were found.</p>}
        </>
      ) : (
        <p role="status">Choose a date range to run the report.</p>
      )}
    </main>
  );
  return canRead ? <AdminShell>{content}</AdminShell> : content;
}
