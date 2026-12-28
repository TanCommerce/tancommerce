import { AdminShell } from "@tanstack/cms-ui-react/primitives";
import { createFileRoute, Link } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";
import { privateHeaders } from "../checkout-client.ts";
import { stripeStaffSubscriptions } from "../stripe-billing.server.ts";
import "../admin-commerce.css";

const statusFilter = z.enum([
  "active",
  "trialing",
  "past_due",
  "unpaid",
  "paused",
  "canceled",
  "incomplete",
  "incomplete_expired",
]);
const search = z.object({
  status: statusFilter.optional().catch(undefined),
  cursor: z.uuid().optional().catch(undefined),
});

function statusLabel(status: string) {
  return status.charAt(0).toUpperCase() + status.slice(1).replaceAll("_", " ");
}

const load = createServerFn({ method: "GET" })
  .validator(search)
  .handler(({ data }) => stripeStaffSubscriptions(getRequest(), data));

export const Route = createFileRoute("/admin/stripe-subscriptions")({
  validateSearch: search,
  loaderDeps: ({ search }) => search,
  loader: ({ deps }) => load({ data: deps }),
  headers: () => privateHeaders,
  head: () => ({ meta: [{ title: "Stripe subscriptions · Admin" }] }),
  component: StaffStripeSubscriptions,
});

function StaffStripeSubscriptions() {
  const result = Route.useLoaderData();
  const { status, cursor } = Route.useSearch();
  return (
    <AdminShell>
      <main className="cms-commerce-admin">
        <h1>Stripe subscriptions</h1>
        {result.kind === "forbidden" && <p role="alert">Staff reporting access is required.</p>}
        {result.kind === "unconfigured" && <p>Stripe subscriptions are not configured.</p>}
        {result.kind === "unavailable" && (
          <p role="alert">The subscriptions could not be loaded.</p>
        )}
        {result.kind === "list" && (
          <>
            <p>{result.list.livemode ? "Live Stripe account" : "Stripe sandbox"}</p>
            <form method="get">
              <label htmlFor="subscription-status">Subscription status</label>
              <select id="subscription-status" name="status" defaultValue={status ?? ""}>
                <option value="">All statuses</option>
                {statusFilter.options.map((value) => (
                  <option value={value} key={value}>
                    {statusLabel(value)}
                  </option>
                ))}
              </select>
              <button type="submit">Filter</button>
            </form>
            {result.list.items.length === 0 ? (
              <p>No subscriptions found.</p>
            ) : (
              <table>
                <thead>
                  <tr>
                    <th scope="col">Signup</th>
                    <th scope="col">Plan</th>
                    <th scope="col">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {result.list.items.map((row) => (
                    <tr key={row.signupId}>
                      <th scope="row">{row.signupId}</th>
                      <td>{row.plan}</td>
                      <td>
                        {statusLabel(row.status)}
                        {row.collectionPaused && " · Payment collection paused"}
                        {row.cancelAtPeriodEnd && " · Ends at period end"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {cursor && (
              <Link to="/admin/stripe-subscriptions" search={{ status }}>
                First page
              </Link>
            )}
            {result.list.nextCursor && (
              <Link
                to="/admin/stripe-subscriptions"
                search={{ status, cursor: result.list.nextCursor }}
              >
                Next page
              </Link>
            )}
          </>
        )}
      </main>
    </AdminShell>
  );
}
