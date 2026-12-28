import { AdminShell } from "@tanstack/cms-ui-react/primitives";
import { createFileRoute, Link } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { formatMoney } from "tancommerce/money";
import { z } from "zod";
import { Button } from "@ui-sdk/react/button";
import { cmsCheckoutRequest } from "../checkout-host.ts";
import { privateHeaders } from "../checkout-client.ts";
import "../admin-commerce.css";

const revenueSchema = z.object({
  byCurrency: z.array(
    z.object({
      currency: z.string().regex(/^[A-Z]{3}$/),
      sevenDay: z.int().nonnegative(),
      thirtyDay: z.int().nonnegative(),
    }),
  ),
});
type RevenueSnapshot = z.infer<typeof revenueSchema>;

const loadRevenue = createServerFn({ method: "GET" }).handler(async () => {
  try {
    const response = await cmsCheckoutRequest(
      getRequest(),
      "tancommerceGetOrderRevenueSnapshot",
      {},
    );
    if (!response.ok) {
      return null;
    }
    return (
      z.object({ result: revenueSchema }).safeParse(await response.json()).data?.result ?? null
    );
  } catch {
    return null;
  }
});

export const Route = createFileRoute("/admin/store-setup")({
  loader: () => loadRevenue(),
  headers: () => privateHeaders,
  head: () => ({ meta: [{ title: "Store setup · Admin" }] }),
  component: StoreSetup,
});

function StoreSetup() {
  const revenue = Route.useLoaderData();
  return (
    <AdminShell>
      <StoreSetupContent revenue={revenue} />
    </AdminShell>
  );
}

export function StoreSetupContent({ revenue }: { revenue?: RevenueSnapshot | null }) {
  return (
    <div className="cms-commerce-admin cms-store-setup">
      <h1>Store setup</h1>
      <p>
        Open the commerce settings this starter supports. Each destination keeps its own staff
        permission checks. Host-owned configuration and unavailable WooCommerce settings are listed
        below so this page does not imply they are configured here.
      </p>

      {revenue !== undefined && (
        <section aria-labelledby="store-setup-revenue">
          <h2 id="store-setup-revenue">Net order revenue</h2>
          {revenue === null ? (
            <p>Order revenue is unavailable.</p>
          ) : revenue.byCurrency.length === 0 ? (
            <p>No paid orders in the last 30 days.</p>
          ) : (
            <table>
              <thead>
                <tr>
                  <th scope="col">Currency</th>
                  <th scope="col">Last 7 days</th>
                  <th scope="col">Last 30 days</th>
                </tr>
              </thead>
              <tbody>
                {revenue.byCurrency.map(({ currency, sevenDay, thirtyDay }) => (
                  <tr key={currency}>
                    <th scope="row">{currency}</th>
                    <td>{formatMoney({ currency, amount: sevenDay })}</td>
                    <td>{formatMoney({ currency, amount: thirtyDay })}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      )}

      <section aria-labelledby="store-setup-shipping">
        <h2 id="store-setup-shipping">Shipping</h2>
        <p>
          Shipping zones and methods use the CMS content editor and its collection access rules.
        </p>
        <div className="cms-store-setup__actions">
          <Button
            className="cms-store-setup__action"
            render={<Link to="/admin/content" search={{ collection: "shipping_zone" }} />}
          >
            Manage shipping zones
          </Button>
          <Button
            className="cms-store-setup__action"
            render={<Link to="/admin/content" search={{ collection: "shipping_method" }} />}
          >
            Manage shipping methods
          </Button>
        </div>
      </section>

      <section aria-labelledby="store-setup-tax">
        <h2 id="store-setup-tax">Tax</h2>
        <p>Set the store tax address, calculation basis, display policy, and tax rates.</p>
        <div className="cms-store-setup__actions">
          <Button className="cms-store-setup__action" render={<Link to="/admin/tax-settings" />}>
            Open tax settings
          </Button>
          <Button className="cms-store-setup__action" render={<Link to="/admin/tax-rates" />}>
            Manage tax rates
          </Button>
        </div>
      </section>

      <section aria-labelledby="store-setup-payments">
        <h2 id="store-setup-payments">Payments</h2>
        <p>Configure supported offline methods and check server-configured provider credentials.</p>
        <div className="cms-store-setup__actions">
          <Button
            className="cms-store-setup__action"
            render={<Link to="/admin/offline-payments" />}
          >
            Configure offline payments
          </Button>
          <Button
            className="cms-store-setup__action"
            render={<Link to="/admin/payment-providers" />}
          >
            Check payment provider connections
          </Button>
        </div>
        <p className="cms-store-setup__note">
          Provider credentials are supplied by the host server. The connection screen performs a
          read-only check; it does not store or edit secrets.
        </p>
      </section>

      <section aria-labelledby="store-setup-operations">
        <h2 id="store-setup-operations">Store operations</h2>
        <p>Set the store calendar, inventory display, and review policy.</p>
        <div className="cms-store-setup__actions">
          <Button
            className="cms-store-setup__action"
            render={<Link to="/admin/selling-countries" />}
          >
            Configure selling countries
          </Button>
          <Button className="cms-store-setup__action" render={<Link to="/admin/weight-unit" />}>
            Configure weight unit
          </Button>
          <Button
            className="cms-store-setup__action"
            render={<Link to="/admin/currency-presentation" />}
          >
            Configure currency presentation
          </Button>
          <Button className="cms-store-setup__action" render={<Link to="/admin/cart-navigation" />}>
            Configure cart navigation
          </Button>
          <Button
            className="cms-store-setup__action"
            render={<Link to="/admin/placeholder-image" />}
          >
            Configure placeholder image
          </Button>
          <Button className="cms-store-setup__action" render={<Link to="/admin/dimension-unit" />}>
            Configure dimension unit
          </Button>
          <Button className="cms-store-setup__action" render={<Link to="/admin/store-profile" />}>
            Configure store profile
          </Button>
          <Button className="cms-store-setup__action" render={<Link to="/admin/store-calendar" />}>
            Configure store calendar
          </Button>
          <Button className="cms-store-setup__action" render={<Link to="/admin/stock-display" />}>
            Configure stock display
          </Button>
          <Button className="cms-store-setup__action" render={<Link to="/admin/review-settings" />}>
            Configure review policy
          </Button>
        </div>
      </section>

      <section aria-labelledby="store-setup-accounts">
        <h2 id="store-setup-accounts">Accounts and privacy</h2>
        <p>
          Configure guest checkout and the checkout privacy notice. Shopper identity and retention
          policies remain host managed.
        </p>
        <div className="cms-store-setup__actions">
          <Button
            className="cms-store-setup__action"
            render={<Link to="/admin/checkout-privacy" />}
          >
            Configure checkout privacy notice
          </Button>
          <Button className="cms-store-setup__action" render={<Link to="/admin/guest-checkout" />}>
            Configure guest checkout
          </Button>
        </div>
      </section>

      <section aria-labelledby="store-setup-email">
        <h2 id="store-setup-email">Email</h2>
        <p>Set the sender identity. Delivery requires a host-configured mail adapter.</p>
        <div className="cms-store-setup__actions">
          <Button className="cms-store-setup__action" render={<Link to="/admin/mail-identity" />}>
            Configure email identity
          </Button>
        </div>
      </section>

      <section aria-labelledby="store-setup-integrations">
        <h2 id="store-setup-integrations">Integrations and advanced settings</h2>
        <p>
          Payment connections are checked under Payments. Additional integrations and deployment
          settings are configured by the host. This starter has no general integration or advanced
          settings editor.
        </p>
      </section>

      <section aria-labelledby="store-setup-host">
        <h2 id="store-setup-host">Host configuration still required</h2>
        <ul className="cms-store-setup__limitations">
          <li>
            Product variants carry their own currency. Currency presentation does not convert prices
            or configure the host locale.
          </li>
          <li>
            Shopper login, registration, account recovery, privacy retention, and address storage
            use host authentication and persistence. This page does not change those policies.
          </li>
          <li>
            Email delivery and sender identity come from the host mail adapter and deployment
            configuration. This page does not expose mail credentials.
          </li>
        </ul>
      </section>

      <section aria-labelledby="store-setup-limitations">
        <h2 id="store-setup-limitations">Not available in this starter</h2>
        <p>
          A resumable WooCommerce-style setup wizard, built-in customer registration and privacy
          policy controls are not included. Their absence does not prevent hosts from composing
          their own CMS routes and policies.
        </p>
      </section>
    </div>
  );
}
