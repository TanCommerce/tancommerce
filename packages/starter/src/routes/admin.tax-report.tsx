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

const searchSchema = z.object({
  startDate: z.iso.date().optional(),
  endDate: z.iso.date().optional(),
});
const taxReportSchema = z.object({
  startDate: z.iso.date(),
  endDate: z.iso.date(),
  timeZone: z.string().min(1),
  dateBasis: z.literal("order_placement"),
  refundsIncluded: z.literal(false),
  ordersIncluded: z.int().nonnegative(),
  ordersMissingTaxBreakdown: z.int().nonnegative(),
  complete: z.boolean(),
  totalsByCurrency: z.array(
    z.object({ currency: z.string().regex(/^[A-Z]{3}$/), taxAmount: z.int().nonnegative() }),
  ),
  byDateAndRate: z.array(
    z.object({
      date: z.iso.date(),
      currency: z.string().regex(/^[A-Z]{3}$/),
      rateId: z.string().min(1).nullable(),
      taxAmount: z.int().nonnegative(),
    }),
  ),
});
type TaxReport = z.infer<typeof taxReportSchema>;

async function loadTaxReport(request: Request, startDate?: string, endDate?: string) {
  if (!startDate && !endDate) {
    return { report: null, reportUnavailable: false };
  }
  if (!startDate || !endDate) {
    return { report: null, reportUnavailable: true };
  }
  try {
    const response = await cmsCheckoutRequest(request, "tancommerceGetOrderTaxReport", {
      startDate,
      endDate,
    });
    if (!response.ok) {
      return { report: null, reportUnavailable: true };
    }
    const body: unknown = await response.json();
    const parsed = z.object({ result: taxReportSchema }).safeParse(body);
    return parsed.success
      ? { report: parsed.data.result, reportUnavailable: false }
      : { report: null, reportUnavailable: true };
  } catch {
    return { report: null, reportUnavailable: true };
  }
}

const load = createServerFn({ method: "GET" })
  .validator(searchSchema)
  .handler(async ({ data }) => loadTaxReport(getRequest(), data.startDate, data.endDate));

export const Route = createFileRoute("/admin/tax-report")({
  validateSearch: searchSchema,
  loader: ({ deps }) => load({ data: deps }),
  headers: () => privateHeaders,
  head: () => ({ meta: [{ title: "Tax report · Admin" }] }),
  component: TaxReportScreen,
});

function TaxReportScreen() {
  const result = Route.useLoaderData();
  const search = Route.useSearch();
  const { session } = Route.useRouteContext();
  const canRead =
    (session.isAdmin || session.role === "editor") &&
    !session.agent &&
    !session.scope?.apiKeyId &&
    !session.scope?.collections &&
    hasPermission(session, "content.read");
  const report: TaxReport | null = result.report;
  const content = (
    <main className="cms-commerce-admin">
      <h1>Tax report</h1>
      <p>
        Original saved order tax totals by the store-local order placement date and saved tax-rate
        ID. The report includes tax from items, shipping, and fees when the order snapshot contains
        the rate allocations.
      </p>
      <form method="get" action="/admin/tax-report">
        <label htmlFor="tax-report-start-date">From date</label>
        <input
          id="tax-report-start-date"
          type="date"
          name="startDate"
          required
          defaultValue={search.startDate}
        />
        <label htmlFor="tax-report-end-date">Through date</label>
        <input
          id="tax-report-end-date"
          type="date"
          name="endDate"
          required
          defaultValue={search.endDate}
        />
        <button type="submit">Run tax report</button>
      </form>
      {result.reportUnavailable ? (
        <p role="alert">
          Tax report is unavailable for these dates. Check staff access and reload.
        </p>
      ) : report ? (
        <>
          <p>
            {report.ordersIncluded} orders with readable tax snapshots from {report.startDate}{" "}
            through {report.endDate} ({report.timeZone}). Dates use order placement time. Refunds
            are not subtracted or grouped by refund date.
          </p>
          {!report.complete ? (
            <p role="alert">
              The report is incomplete. {report.ordersMissingTaxBreakdown} authorized order
              {report.ordersMissingTaxBreakdown === 1 ? " has" : "s have"} no saved tax breakdown,
              so their tax is not included.
            </p>
          ) : null}
          <h2>Tax total by currency</h2>
          {report.totalsByCurrency.length > 0 ? (
            <ul aria-label="Tax totals by currency">
              {report.totalsByCurrency.map(({ currency, taxAmount }) => (
                <li key={currency}>{formatMoney({ amount: taxAmount, currency })}</li>
              ))}
            </ul>
          ) : (
            <p role="status">
              {report.ordersMissingTaxBreakdown > 0
                ? "No tax totals can be shown because eligible orders are missing saved tax breakdowns."
                : "No eligible orders were found for these dates."}
            </p>
          )}
          <AdminDataTable
            caption="Original order tax by local placement date and saved rate ID"
            rows={report.byDateAndRate}
            getRowId={(row) => `${row.date}:${row.currency}:${row.rateId}`}
            columns={[
              { id: "date", label: "Order date", render: (row) => row.date },
              { id: "currency", label: "Currency", render: (row) => row.currency },
              {
                id: "rate",
                label: "Saved tax-rate ID",
                render: (row) => row.rateId ?? "Unattributed",
              },
              {
                id: "tax",
                label: "Tax amount",
                render: (row) => formatMoney({ amount: row.taxAmount, currency: row.currency }),
              },
            ]}
          />
          {report.byDateAndRate.length === 0 ? (
            <p role="status">No recorded tax amounts match these dates.</p>
          ) : null}
          <p>
            This bounded report does not provide WooCommerce Analytics Date Paid filtering, refund
            date adjustments, rate names or jurisdiction labels, queued CSV exports, or historical
            snapshots that were never saved.
          </p>
        </>
      ) : (
        <p role="status">Choose a date range to run the report.</p>
      )}
    </main>
  );

  return canRead ? <AdminShell>{content}</AdminShell> : content;
}
