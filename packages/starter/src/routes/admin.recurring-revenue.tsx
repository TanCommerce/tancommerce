import { AdminShell } from "@tanstack/cms-ui-react/primitives";
import { createFileRoute } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { formatMoney } from "tancommerce/money";
import { privateHeaders } from "../checkout-client.ts";
import { stripeRecurringRevenue } from "../stripe-billing.server.ts";
import "../admin-commerce.css";

const load = createServerFn({ method: "GET" }).handler(() => stripeRecurringRevenue(getRequest()));

export const Route = createFileRoute("/admin/recurring-revenue")({
  loader: () => load(),
  headers: () => privateHeaders,
  head: () => ({ meta: [{ title: "Recurring revenue · Admin" }] }),
  component: RecurringRevenueScreen,
});

function formatRecurringRevenue(row: { amount: number; currency: string }) {
  const formatter = new Intl.NumberFormat("en-US", { style: "currency", currency: row.currency });
  const currencyDigits = formatter.resolvedOptions().maximumFractionDigits;
  // Stripe stores ISK and UGX prices with two digits for backward compatibility.
  const stripeDigits = row.currency === "ISK" || row.currency === "UGX" ? 2 : (currencyDigits ?? 2);
  return formatMoney(row, "en-US", stripeDigits);
}

function RecurringRevenueScreen() {
  const result = Route.useLoaderData();
  return (
    <AdminShell>
      <main className="cms-commerce-admin">
        <h1>Monthly recurring revenue</h1>
        {result.kind === "forbidden" && <p role="alert">Staff reporting access is required.</p>}
        {result.kind === "unconfigured" && <p>Stripe subscriptions are not configured.</p>}
        {result.kind === "unavailable" && (
          <p role="alert">The Stripe recurring revenue report could not be loaded.</p>
        )}
        {result.kind === "report" && (
          <>
            <p>
              {result.report.livemode ? "Live Stripe account." : "Stripe sandbox."} Active
              subscription list prices are normalized to a month before discounts, credits, and
              separate taxes. Trials and paused collections are excluded.
            </p>
            {result.report.unsupported > 0 && (
              <p>Unsupported subscription prices excluded: {result.report.unsupported}.</p>
            )}
            {result.report.byCurrency.length === 0 ? (
              <p>No active fixed-price subscriptions to report.</p>
            ) : (
              <table>
                <thead>
                  <tr>
                    <th scope="col">Currency</th>
                    <th scope="col">Subscriptions</th>
                    <th scope="col">Gross monthly recurring revenue</th>
                  </tr>
                </thead>
                <tbody>
                  {result.report.byCurrency.map((row) => (
                    <tr key={row.currency}>
                      <th scope="row">{row.currency}</th>
                      <td>{row.subscriptions}</td>
                      <td>{formatRecurringRevenue(row)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </>
        )}
      </main>
    </AdminShell>
  );
}
