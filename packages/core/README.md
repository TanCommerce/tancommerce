# TanCommerce

TanCommerce adds a product catalog to a TanStack CMS app. Staff publish products and variants in the CMS admin. Storefronts can read their SKUs, prices in minor units, and stock availability through `tancommerce/catalog`.

The catalog alpha supports USD, EUR, and GBP. Cart, checkout, payments, and orders are planned for later releases.

## Install the alpha

Use Node 22.18+ with Git and pnpm. This alpha uses TanStack CMS `main` at `41e86d5baadbfb75f15354a5ce45a790b9bb54e6`. The CMS packages are still pre-release, so the included script builds them locally from that revision. Run these commands from your app directory.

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

```ts
import { readCatalog } from "tancommerce/catalog";

const products = await readCatalog();
```

## Enable the private cart in the workspace build

Create the build-time plugin with `createTancommerceDefinition({ cart: true })`. Reuse that definition
when registering `tancommerce({ definition: commerceDefinition, resolveCartOwner })` on the server.
The resolver verifies the host's shopper or guest session and returns a stable identity, or `null`
for an anonymous caller. Include the tenant in that identity if the host serves multiple tenants.
Keep the resolver independent of the CMS staff session.

The CMS exposes `tancommerceGetCart` and `tancommerceSetCartItem` for the verified shopper's cart.
See the [cart contract](../../specs/001-checkout-reliability/contracts/cart.md) for the request shapes
and privacy behavior. The published catalog alpha continues to use the catalog-only definition.

The workspace also exposes `tancommerceGetCheckoutQuote` and `tancommerceConfirmCheckout` under the
same configuration. The quote returns a merchandise subtotal, any price changes, and a quote
version. Posting an accepted version holds stock for 15 minutes on the CMS Postgres adapter or
its PGlite development mode. See the [checkout contract](../../specs/001-checkout-reliability/contracts/checkout-quote.md)
for request, retry, and error behavior.
