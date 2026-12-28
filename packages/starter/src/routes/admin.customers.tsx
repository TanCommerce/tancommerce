import { AdminShell } from "@tanstack/cms-ui-react/primitives";
import { createFileRoute, Link } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { privateHeaders } from "../checkout-client.ts";
import { staffCustomerSearch } from "../staff-customer-search.ts";
import { readStaffCustomers } from "../staff-customers.server.ts";
import "../admin-commerce.css";

const load = createServerFn({ method: "GET" })
  .validator(staffCustomerSearch)
  .handler(({ data }) => readStaffCustomers(getRequest(), data));

export const Route = createFileRoute("/admin/customers")({
  validateSearch: staffCustomerSearch,
  loaderDeps: ({ search }) => search,
  loader: ({ deps }) => load({ data: deps }),
  headers: () => privateHeaders,
  head: () => ({ meta: [{ title: "Customers · Admin" }] }),
  component: Customers,
});

function Customers() {
  const result = Route.useLoaderData();
  const { customer, ...search } = Route.useSearch();
  return (
    <AdminShell>
      <main className="cms-commerce-admin">
        <h1>{customer ? "Customer details" : "Customers"}</h1>
        {result.kind === "forbidden" && <p role="alert">Staff customer access is required.</p>}
        {result.kind === "unconfigured" && <p>The host has not configured a customer directory.</p>}
        {result.kind === "unavailable" && <p role="alert">Customer records are unavailable.</p>}
        {customer && (
          <Link to="/admin/customers" search={search}>
            Back to customers
          </Link>
        )}
        {(result.kind === "list" || result.kind === "invalid-dates") && (
          <form method="get" aria-label="Filter customers">
            <label>
              Name or email{" "}
              <input name="search" type="search" maxLength={100} defaultValue={search.search} />
            </label>
            <label>
              Joined from <input name="from" type="date" defaultValue={search.from} />
            </label>
            <label>
              Joined through <input name="to" type="date" defaultValue={search.to} />
            </label>
            <button type="submit">Filter customers</button>
          </form>
        )}
        {result.kind === "invalid-dates" && (
          <p role="alert">The end date must follow the start date.</p>
        )}
        {result.kind === "list" && (
          <>
            {!result.page.items.length ? (
              <p>No matching customers.</p>
            ) : (
              <table>
                <thead>
                  <tr>
                    <th scope="col">Email</th>
                    <th scope="col">Name</th>
                    <th scope="col">Account</th>
                    <th scope="col">Orders</th>
                    <th scope="col">Joined (UTC)</th>
                  </tr>
                </thead>
                <tbody>
                  {result.page.items.map((row) => (
                    <tr key={row.reference}>
                      <th scope="row">
                        <Link to="/admin/customers" search={{ ...search, customer: row.reference }}>
                          {row.email}
                        </Link>
                      </th>
                      <td>{row.name || "—"}</td>
                      <td>{row.kind === "account" ? "Account" : "Guest"}</td>
                      <td>{row.orderCount}</td>
                      <td>{row.joinedAt.slice(0, 10)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {search.cursor && (
              <Link to="/admin/customers" search={{ ...search, cursor: undefined }}>
                First page
              </Link>
            )}
            {result.page.nextCursor && (
              <Link to="/admin/customers" search={{ ...search, cursor: result.page.nextCursor }}>
                Next page
              </Link>
            )}
          </>
        )}
        {result.kind === "customer" && (
          <>
            <h2>{result.detail.customer.name || result.detail.customer.email}</h2>
            {result.detail.customer.name && <p>{result.detail.customer.email}</p>}
            <p>
              {result.detail.customer.kind === "account" ? "Account" : "Guest"} · Joined{" "}
              {result.detail.customer.joinedAt.slice(0, 10)}
            </p>
            <h3>Recent orders</h3>
            {result.detail.orders.length ? (
              <ul>
                {result.detail.orders.map((order) => (
                  <li key={order.orderId}>
                    <Link to="/admin/orders" search={{ orderId: order.orderId }}>
                      {order.orderNumber}
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <p>No orders to display.</p>
            )}
            <h3>Subscriptions</h3>
            {result.detail.subscriptions.length ? (
              <ul>
                {result.detail.subscriptions.map((subscription) => (
                  <li key={subscription.reference}>
                    {subscription.provider} · {subscription.status.replaceAll("_", " ")}
                  </li>
                ))}
              </ul>
            ) : (
              <p>No subscriptions to display.</p>
            )}
          </>
        )}
      </main>
    </AdminShell>
  );
}
