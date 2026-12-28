import { AdminShell } from "@tanstack/cms-ui-react/primitives";
import { createFileRoute } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { formatStripeMoney } from "../stripe-money.ts";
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
        {"paystack" in result && result.paystack !== undefined && (
          <section aria-labelledby="paystack-subscription-attention">
            <h2 id="paystack-subscription-attention">Paystack subscription alerts</h2>
            {result.paystack === null ? (
              <p>Paystack subscription alerts could not be loaded.</p>
            ) : (
              <p>
                {result.paystack.count === 1
                  ? "1 subscription needs payment attention."
                  : `${result.paystack.count} subscriptions need payment attention.`}
              </p>
            )}
          </section>
        )}
        {result.kind === "report" && (
          <>
            <p>
              {result.report.livemode ? "Live Stripe account." : "Stripe sandbox."} Active
              subscription list prices are normalized to a month before discounts, credits, and
              separate taxes. Trials and paused collections are excluded.
            </p>
            <section aria-labelledby="past-due-subscriptions">
              <h2 id="past-due-subscriptions">Past-due subscriptions</h2>
              {result.pastDue === null ? (
                <p>Past-due subscriptions could not be loaded.</p>
              ) : (
                <>
                  <p>
                    {result.pastDue.count === 0
                      ? "No past-due subscriptions."
                      : `${result.pastDue.count} past due.`}
                  </p>
                  {result.pastDue.prices.length > 0 && (
                    <ul aria-label="Recurring list prices">
                      {result.pastDue.prices.map((price, index) => (
                        <li key={index}>
                          {formatStripeMoney(price)} every{" "}
                          {price.intervalCount === 1
                            ? price.interval
                            : `${price.intervalCount} ${price.interval}s`}
                        </li>
                      ))}
                    </ul>
                  )}
                </>
              )}
            </section>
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
                      <td>{formatStripeMoney(row)}</td>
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
