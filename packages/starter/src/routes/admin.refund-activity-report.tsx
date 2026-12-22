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
const refundActivityReportSchema = z.object({
  scope: z.literal("single_store_refund_ledger"),
  ordersScanned: z.int().nonnegative(),
  marketplaceOrdersExcluded: z.int().nonnegative(),
  startDate: z.iso.date(),
  endDate: z.iso.date(),
  timeZone: z.string().min(1),
  dateBasis: z.literal("refund_entry_created_at"),
  recordedRefundCount: z.int().nonnegative(),
  providerOutcomesExcludedByStatus: z.object({
    provider_pending: z.int().nonnegative(),
    provider_unknown: z.int().nonnegative(),
    provider_failed: z.int().nonnegative(),
  }),
  totalsByCurrency: z.array(
    z.object({
      currency: z.string().regex(/^[A-Z]{3}$/),
      amount: z.int().nonnegative(),
      refunds: z.int().nonnegative(),
    }),
  ),
  byDate: z.array(
    z.object({
      date: z.iso.date(),
      currency: z.string().regex(/^[A-Z]{3}$/),
      amount: z.int().nonnegative(),
      refunds: z.int().nonnegative(),
    }),
  ),
});
type RefundActivityReport = z.infer<typeof refundActivityReportSchema>;

async function loadRefundActivityReport(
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
    const response = await cmsCheckoutRequest(request, "tancommerceGetRefundActivityReport", {
      startDate: input.startDate,
      endDate: input.endDate,
    });
    if (!response.ok) {
      return { report: null, reportUnavailable: true };
    }
    const body: unknown = await response.json();
    const parsed = z.object({ result: refundActivityReportSchema }).safeParse(body);
    return parsed.success
      ? { report: parsed.data.result, reportUnavailable: false }
      : { report: null, reportUnavailable: true };
  } catch {
    return { report: null, reportUnavailable: true };
  }
}

const load = createServerFn({ method: "GET" })
  .validator(searchSchema)
  .handler(async ({ data }) => loadRefundActivityReport(getRequest(), data));

export const Route = createFileRoute("/admin/refund-activity-report")({
  validateSearch: searchSchema,
  loaderDeps: ({ search }) => search,
  loader: ({ deps }) => load({ data: deps }),
  headers: () => privateHeaders,
  head: () => ({ meta: [{ title: "Refund activity report · Admin" }] }),
  component: RefundActivityReportScreen,
});

function RefundActivityReportScreen() {
  const result = Route.useLoaderData();
  const search = Route.useSearch();
  const { session } = Route.useRouteContext();
  const canRead =
    (session.isAdmin || session.role === "editor") &&
    !session.agent &&
    !session.scope?.apiKeyId &&
    !session.scope?.collections &&
    hasPermission(session, "content.read");
  const report: RefundActivityReport | null = result.report;
  const unconfirmedProviderOutcomes = report
    ? Object.values(report.providerOutcomesExcludedByStatus).reduce(
        (total, count) => total + count,
        0,
      )
    : 0;
  const content = (
    <main className="cms-commerce-admin">
      <h1>Refund activity report</h1>
      <p>
        Single-store refund ledger entries grouped by the store-local date when each ledger entry
        was created. A Stripe entry can be created before the provider confirms success, so this
        date is not the confirmation or settlement date.
      </p>
      <form method="get" action="/admin/refund-activity-report" role="search">
        <label htmlFor="refund-activity-start-date">From date</label>
        <input
          id="refund-activity-start-date"
          type="date"
          name="startDate"
          required
          defaultValue={search.startDate}
        />
        <label htmlFor="refund-activity-end-date">Through date</label>
        <input
          id="refund-activity-end-date"
          type="date"
          name="endDate"
          required
          defaultValue={search.endDate}
        />
        <button type="submit">Run refund activity report</button>
      </form>
      {result.reportUnavailable ? (
        <p role="alert">Refund activity report is unavailable. Check the dates and staff access.</p>
      ) : report ? (
        <>
          <p>
            {report.recordedRefundCount} recorded refunds from {report.startDate} through{" "}
            {report.endDate} ({report.timeZone}). This report scanned {report.ordersScanned}{" "}
            authorized orders and excluded {report.marketplaceOrdersExcluded} marketplace orders.
          </p>
          <ul aria-label="Confirmed refund totals by currency">
            {report.totalsByCurrency.map((total) => (
              <li key={total.currency}>
                {total.currency}: {formatMoney({ currency: total.currency, amount: total.amount })}{" "}
                ({total.refunds} refunds)
              </li>
            ))}
          </ul>
          {report.totalsByCurrency.length === 0 ? (
            <p role="status">No recorded single-store refunds were found for these dates.</p>
          ) : null}
          {unconfirmedProviderOutcomes > 0 ? (
            <p role="alert">
              {unconfirmedProviderOutcomes} provider refund outcome
              {unconfirmedProviderOutcomes === 1 ? " is" : "s are"} pending, unknown, or failed and
              excluded from confirmed totals. Review the order payment exceptions and provider
              records.
            </p>
          ) : null}
          <AdminDataTable
            caption="Recorded refund activity by store-local ledger date and currency"
            rows={report.byDate}
            getRowId={(row) => row.date + ":" + row.currency}
            columns={[
              { id: "date", label: "Ledger date", render: (row) => row.date },
              { id: "currency", label: "Currency", render: (row) => row.currency },
              {
                id: "amount",
                label: "Refund amount",
                render: (row) => formatMoney({ currency: row.currency, amount: row.amount }),
              },
              { id: "refunds", label: "Refund entries", render: (row) => row.refunds },
            ]}
          />
          <p>
            Marketplace refund allocations are excluded. Amounts are recorded ledger amounts, not
            WooCommerce Revenue report returns or net sales, and this report does not prove provider
            settlement or place provider confirmation on its date. It scans authorized order ledgers
            because a refund can be created after its order date, which can make it slow on stores
            with large order histories.
          </p>
        </>
      ) : (
        <p role="status">Choose a date range to run the refund activity report.</p>
      )}
    </main>
  );

  return canRead ? <AdminShell>{content}</AdminShell> : content;
}
