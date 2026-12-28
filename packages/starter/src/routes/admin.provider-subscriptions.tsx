import { AdminShell } from "@tanstack/cms-ui-react/primitives";
import { createFileRoute, Link } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";
import { privateHeaders } from "../checkout-client.ts";
import { readStaffProviderSubscriptions } from "../provider-subscriptions.server.ts";
import "../admin-commerce.css";

const search = z.object({
  provider: z.enum(["paystack", "flutterwave"]).catch("paystack"),
  cursor: z.uuid().optional(),
});

const load = createServerFn({ method: "GET" })
  .validator(search)
  .handler(({ data }) => readStaffProviderSubscriptions(getRequest(), data));

export const Route = createFileRoute("/admin/provider-subscriptions")({
  validateSearch: search,
  loaderDeps: ({ search }) => search,
  loader: ({ deps }) => load({ data: deps }),
  headers: () => privateHeaders,
  head: () => ({ meta: [{ title: "Paystack and Flutterwave subscriptions · Admin" }] }),
  component: ProviderSubscriptions,
});

function ProviderSubscriptions() {
  const page = Route.useLoaderData();
  const { provider, cursor } = Route.useSearch();
  return (
    <AdminShell>
      <main className="cms-commerce-admin">
        <h1>Paystack and Flutterwave subscriptions</h1>
        {page.kind === "forbidden" ? (
          <p role="alert">Staff reporting access is required.</p>
        ) : (
          <>
            <nav aria-label="Subscription providers">
              <Link to="/admin/provider-subscriptions" search={{ provider: "paystack" }}>
                Paystack
              </Link>{" "}
              <Link to="/admin/provider-subscriptions" search={{ provider: "flutterwave" }}>
                Flutterwave
              </Link>
            </nav>
            <h2>{provider === "paystack" ? "Paystack" : "Flutterwave"}</h2>
            {page.kind === "unconfigured" && (
              <p>The host has not configured a staff subscription list for this provider.</p>
            )}
            {page.kind === "unavailable" && (
              <p role="alert">The subscriptions could not be loaded.</p>
            )}
            {page.kind === "list" && (
              <>
                {page.items.length === 0 ? (
                  <p>No subscriptions found.</p>
                ) : (
                  <table>
                    <thead>
                      <tr>
                        <th scope="col">Subscription reference</th>
                        <th scope="col">Provider status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {page.items.map(({ reference, status }) => (
                        <tr key={reference}>
                          <th scope="row">{reference}</th>
                          <td>{status}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
                {cursor && (
                  <Link to="/admin/provider-subscriptions" search={{ provider }}>
                    First page
                  </Link>
                )}
                {page.nextCursor && (
                  <Link
                    to="/admin/provider-subscriptions"
                    search={{ provider, cursor: page.nextCursor }}
                  >
                    Next page
                  </Link>
                )}
              </>
            )}
          </>
        )}
      </main>
    </AdminShell>
  );
}
