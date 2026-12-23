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
  dateBasis: z.literal("order_placement_and_refund_recorded_at"),
  refundsIncluded: z.literal(true),
  ordersIncluded: z.int().nonnegative(),
  ordersMissingTaxBreakdown: z.int().nonnegative(),
  refundsIncludedCount: z.int().nonnegative(),
  refundsMissingRecordedAt: z.int().nonnegative(),
  refundsMissingTaxAllocation: z.int().nonnegative(),
  unconfirmedRefunds: z.int().nonnegative(),
  marketplaceOrdersWithRefunds: z.int().nonnegative(),
  complete: z.boolean(),
  totalsByCurrency: z.array(
    z.object({ currency: z.string().regex(/^[A-Z]{3}$/), taxAmount: z.int().safe() }),
  ),
  byDateAndRate: z.array(
    z.object({
      date: z.iso.date(),
      currency: z.string().regex(/^[A-Z]{3}$/),
      rateId: z.string().min(1).nullable(),
      taxAmount: z.int().safe(),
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
        Saved order tax and recorded refund-tax adjustments by store-local order or refund date and
        saved tax-rate ID. The report includes item, shipping, and fee tax when the saved order and
        refund components contain those rate allocations.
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
            through {report.endDate} ({report.timeZone}), with {report.refundsIncludedCount} refunds
            with allocated tax. Original tax uses order placement time; refund tax is negative on
            the saved refund date.
          </p>
          {!report.complete ? (
            <p role="alert">
              The report is incomplete because some saved tax or refund facts cannot be reconciled.
              {report.ordersMissingTaxBreakdown > 0
                ? ` ${report.ordersMissingTaxBreakdown} authorized order${report.ordersMissingTaxBreakdown === 1 ? " has" : "s have"} no saved tax breakdown.`
                : null}
              {report.refundsMissingRecordedAt > 0
                ? ` ${report.refundsMissingRecordedAt} recorded Stripe refund${report.refundsMissingRecordedAt === 1 ? " has" : "s have"} no provider creation time.`
                : null}
              {report.refundsMissingTaxAllocation > 0
                ? ` ${report.refundsMissingTaxAllocation} refund${report.refundsMissingTaxAllocation === 1 ? " has" : "s have"} no verifiable saved tax allocation.`
                : null}
              {report.unconfirmedRefunds > 0
                ? ` ${report.unconfirmedRefunds} refund${report.unconfirmedRefunds === 1 ? " is" : "s are"} pending or have an unknown provider outcome.`
                : null}
              {report.marketplaceOrdersWithRefunds > 0
                ? ` ${report.marketplaceOrdersWithRefunds} marketplace order${report.marketplaceOrdersWithRefunds === 1 ? " has" : "s have"} refund tax outside this single-store report.`
                : null}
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
            caption="Order and refund tax by local event date and saved rate ID"
            rows={report.byDateAndRate}
            getRowId={(row) => `${row.date}:${row.currency}:${row.rateId}`}
            columns={[
              { id: "date", label: "Event date", render: (row) => row.date },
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
            This bounded report does not provide WooCommerce Analytics Date Paid filtering, rate
            names or jurisdiction labels, queued CSV exports, or historical tax allocations that
            were never saved. Marketplace refund tax and refund records without a verifiable date or
            component allocation keep the result incomplete.
          </p>
        </>
      ) : (
        <p role="status">Choose a date range to run the report.</p>
      )}
    </main>
  );

  return canRead ? <AdminShell>{content}</AdminShell> : content;
}
