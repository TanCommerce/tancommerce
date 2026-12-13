# TanCommerce

TanCommerce adds a product catalog to a TanStack CMS app. Staff publish products and variants in the CMS admin. Storefronts can read their SKUs, prices in minor units, and stock availability through `tancommerce/catalog`.

The catalog supports USD, EUR, and GBP. Version `0.1.0-alpha.0` is catalog-only. The published `0.1.0-alpha.1` adds private carts, platform-owned Stripe checkout, stock reservations, payment settlement and recovery. The npm `latest` and `alpha` tags can point to different versions; check them before installing.

## Install the alpha

Use Node 22.18+ with Git and pnpm. These commands install the catalog-only `0.1.0-alpha.0`, which uses TanStack CMS `main` at `41e86d5baadbfb75f15354a5ce45a790b9bb54e6`. The CMS packages are still pre-release, so the included script builds them locally from that revision. Run these commands from your app directory. For a published checkout starter pinned to `0.1.0-alpha.1`, follow the [creator guide](../create/README.md).

```bash
build_dir=$(mktemp -d)
npm pack tancommerce@0.1.0-alpha.0 --pack-destination "$build_dir"
tar -xzf "$build_dir/tancommerce-0.1.0-alpha.0.tgz" -C "$build_dir"
node "$build_dir/package/scripts/prepare-cms.mjs"
pnpm add @tanstack/cms-core@file:.tanstack-cms/core tancommerce@0.1.0-alpha.0
```

Use the built CMS packages from `.tanstack-cms` for any other `@tanstack/cms-*` dependencies your app mounts. Install them from those directories and point your pnpm overrides for the corresponding CMS packages at the same local copies so every package shares the same CMS runtime.

## Add the plugin

Append `tancommerceDefinition` to the existing plugin definitions.

```ts
// cms.definition.ts
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import { tancommerceDefinition } from "tancommerce/definition";

export const definition = defineCmsDefinition({
  collections: [],
  plugins: [tancommerceDefinition],
});
```

Append `tancommerce()` to your host's CMS runtime plugins and retain the host's storage and staff auth configuration.

```ts
// cms.config.ts
import { defineCms } from "@tanstack/cms-core";
import { tancommerce } from "tancommerce";
import { definition } from "./cms.definition";

export const cms = defineCms(definition, {
  blockTypes: [],
  plugins: [tancommerce()],
});
```

## Read the catalog

Call `readCatalog()` inside a server loader after registering the CMS. The result includes published products with published, active variants. The catalog offers price and availability for display. Use your app's existing routing and rendering to present it.

In `0.1.0-alpha.1` and the current workspace, each variant tracks inventory by default, including existing variants without an explicit setting. To sell without a quantity limit, turn off **Track inventory** and set **Stock status when inventory is not tracked** to `in_stock`. Set it to `out_of_stock` to make the variant unavailable. Untracked variants do not consume stock at payment; tracked variants continue to use checkout reservations. If tracking is enabled during an existing checkout, its hold counts against the newly tracked quantity and fulfillment may require staff attention if there is insufficient stock. The catalog-only `0.1.0-alpha.0` does not include these settings.

```ts
import { readCatalog } from "tancommerce/catalog";

const products = await readCatalog();
```

## Enable the private cart and checkout

The following APIs are available in `0.1.0-alpha.1` and the current workspace; they are not included in the catalog-only `0.1.0-alpha.0`.

The current checkout deployment is single-tenant and processes platform-owned sales. Tenant and
seller isolation are not implemented. Before extending it to multiple tenants or sellers, verify
tenant identity and scope across storefront sessions, CMS operations, staff and agent access,
provider webhooks, recovery credentials, and background work. Verify that every database query,
unique key, reservation, order, event, audit entry, and migration uses the same tenant scope.
For marketplace checkout, verify seller attribution, payment allocation, transfers, refunds,
and cross-seller access before enabling those paths.

Create the build-time plugin with `createTancommerceDefinition({ cart: true })`. Reuse that definition
when registering `tancommerce({ definition: commerceDefinition, resolveCartOwner })` on the server.
The resolver verifies the host's shopper or guest session and returns a stable identity, or `null`
for an anonymous caller. Include the tenant in that identity if the host serves multiple tenants.
Keep the resolver independent of the CMS staff session.

The CMS exposes `tancommerceGetCart` and `tancommerceSetCartItem` for the verified shopper's cart.
See the [cart tests](https://github.com/TanCommerce/tancommerce/blob/main/packages/core/tests/cart.test.ts) for request and privacy examples. The published catalog alpha continues to use the catalog-only definition.

The workspace also exposes `tancommerceGetCheckoutQuote` and `tancommerceConfirmCheckout` under the
same configuration. The quote returns a merchandise subtotal, any price changes, the itemized
adjustments, the payable total, and a quote version. Posting an accepted version holds stock for
15 minutes on the CMS Postgres adapter or
its PGlite development mode. See the [checkout operation tests](https://github.com/TanCommerce/tancommerce/blob/main/packages/core/tests/checkout-operation-contract.test.ts) for request, retry, and error examples.

To enable hosted checkout, pass `stripeCheckout: { successUrl, cancelUrl }` to the server plugin
and set `STRIPE_SECRET_KEY` in the server environment. An optional `resolveAdjustments` callback
calculates shipping, discounts, and tax from trusted server context during quote and confirmation.
With an active confirmed hold, call `tancommerceStartCheckout` with the checkout ID to get the
Stripe-hosted URL. Reuse that checkout ID to resume the same Session.

Forward Stripe's original webhook request to `handleStripeCheckoutWebhook(request)` in the host's
server route and set `STRIPE_WEBHOOK_SECRET` on the server. Query `tancommerceGetCheckoutStatus`
with the checkout ID to read persisted payment and fulfillment status for the shopper or staff.

The owner can call `tancommerceCancelCheckout` to explicitly cancel an unpaid Session. CMS admins
can list and retry recorded payments and fulfillment exceptions. Use `authorizeCheckoutRecovery`
to grant that access to other staff.

To type checkout operations in `@tanstack/cms-client`, include `CheckoutOps` in the host's
CMS registration. For a definition named `definition`:

```ts fixture=hostDefinition
import type { CheckoutOps } from "tancommerce";

declare module "@tanstack/cms-core" {
  interface Register {
    cms: typeof definition.config & { ops: CheckoutOps };
  }
}
```

Combine this with the host's existing `Register` declaration if it already has one.

For guest order recovery, configure `resolveShopperKind` to classify the verified shopper,
use `guestOrderRecovery` to register the outbox worker, and mount
`handleGuestOrderRecovery(request, options)` on host routes. Supply an HTTPS origin, a server-only
lookup key, and an injected mail adapter. The [starter setup](../starter/README.md#enable-checkout)
shows how these pieces fit together.
