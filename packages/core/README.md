# TanCommerce

TanCommerce adds commerce APIs and Stripe-first checkout to [TanStack CMS](https://github.com/TanStack/cms). It provides products, variants, catalog queries, carts, inventory reservations, orders, and server-side payment operations. The CMS host remains responsible for shopper and staff identity, routes, storage, and deployment.

TanCommerce is in prerelease. The package is `tancommerce`; optional integrations are separate `@tancommerce/*` packages. This package does not use the WordPress runtime or theme system.

## Start a catalog storefront

Create a local TanStack Start storefront with the published creator:

```bash
pnpm dlx @tancommerce/create@alpha my-store
cd my-store
node scripts/prepare-cms.mjs
pnpm install
pnpm run dev
```

The default template is a catalog demo. It uses local PGlite storage and demo staff authentication. The published creator template pins its own TanCommerce and TanStack CMS versions. Check the generated `package.json`, workspace file, and README when you need to know those exact versions. The generated setup is for local evaluation and needs host-specific authentication, storage, routes, and deployment work before production use.

The creator also accepts `--checkout` for a single-merchant, platform-owned Stripe example:

```bash
pnpm dlx @tancommerce/create@alpha my-store --checkout
```

Follow the generated README and `.env.example`. Keep Stripe credentials and webhook secrets on the server. This starter is an alpha integration example. It does not configure a marketplace, seller payouts, or a production Stripe account.

## Add TanCommerce to an existing CMS app

Use Node.js 22.18 or newer and a compatible TanStack CMS installation. TanCommerce declares `@tanstack/cms-core@0.1.0` as a peer dependency. Install the current prerelease with the explicit `alpha` dist-tag:

```bash
build_dir=$(mktemp -d)
pnpm pack tancommerce@alpha --pack-destination "$build_dir"
tar -xzf "$build_dir"/tancommerce-*.tgz -C "$build_dir"
node "$build_dir/package/scripts/prepare-cms.mjs"
pnpm add @tanstack/cms-core@file:.tanstack-cms/core tancommerce@alpha
```

The preparation script builds the TanStack CMS source revision used for this TanCommerce release into `.tanstack-cms`. Install other required CMS packages from their corresponding directories there, and configure pnpm overrides so the app uses the same CMS runtime.

Add the commerce definition to the CMS definition:

```ts
// cms.definition.ts
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import { tancommerceDefinition } from "tancommerce/definition";

export const definition = defineCmsDefinition({
  collections: [],
  plugins: [tancommerceDefinition],
});
```

Register the runtime plugin beside your host's existing plugins:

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

This registers the catalog. To use carts and checkout, create the definition with `createTancommerceDefinition({ cart: true })` and configure the runtime with a server-side `resolveCartOwner` that returns the shopper identity from trusted host session data.

## Read the catalog

Call catalog APIs from server code, such as a route loader. Queries include published products and their published, active variants:

```ts
import { readCatalog } from "tancommerce/catalog";

const products = await readCatalog();
const matching = await readCatalog({ search: "mug" });
```

Catalog search and filtering operate over the visible catalog. Choose where and how often to query based on the size of your store.

## Checkout requirements

Checkout amounts are calculated on the server. Client-sent prices and totals do not determine what is charged. A hosted store needs storage that supports atomic transactions and collection locks. Use the transaction-capable PostgreSQL adapter for hosted checkout. PGlite is for local development.

The host must provide the shopper session resolver, server-only Stripe credentials, checkout URLs, the original Stripe webhook request, and trusted shipping and tax inputs through `resolveAdjustments`. The callback's items include the current product's server-derived `taxStatus` (`taxable`, `shipping`, or `none`) and `taxClass` slug, with an empty class representing WooCommerce's standard class. Product variants inherit this metadata from their parent product. These staff-only fields are omitted from public catalog, cart, and quote data, and the quote version changes when they change. Staff manage additional classes in the private `tax_class` collection. A non-empty product class must match a published class, otherwise checkout fails before trusted pricing or payment. The product field remains a slug entry, so staff choose its value from the class catalog. The callback must still apply the host's configured tax address, rates, and policy. TanCommerce does not provide tax registration or advice, live carrier rates, or a hosted application. Keep payment secrets out of CMS documents and browser code.

Core also exports `calculateSingleRateTax` for one non-compound rate in basis points. It accepts an entered price in integer minor units and an inclusive or exclusive price basis, then returns net, tax, and gross amounts with half-up rounding. It does not select tax rates or classes, combine rates, calculate shipping tax or exemptions, or run as a checkout adjustment. This helper alone does not establish tax parity.

## Optional packages

- [`@tancommerce/create`](https://github.com/TanCommerce/tancommerce/tree/main/packages/create) scaffolds a catalog storefront or checkout example.
- [`@tancommerce/min-max-quantity`](https://github.com/TanCommerce/tancommerce/tree/main/packages/min-max-quantity) adds optional product and variant quantity rules. Install compatible `@alpha` versions of the core and extension.
- [Paystack](https://github.com/TanCommerce/tancommerce/tree/main/packages/paystack) and [Flutterwave](https://github.com/TanCommerce/tancommerce/tree/main/packages/flutterwave) adapters have provider-specific configuration and verification requirements. See their guides before enabling them.

TanCommerce owns commerce rules and server-side checkout behavior. The host owns authentication, storage provisioning, route placement, and deployment. For CMS-native integration examples, see the [TanStack CMS ecommerce starter](https://github.com/TanStack/cms/tree/main/starters/ecommerce-storefront) and [CMS architecture seams](https://github.com/TanStack/cms/blob/main/docs/architecture/seams.md).

## Versions and releases

Use `tancommerce@alpha` to install the current prerelease. The npm `latest` dist-tag can point to any published version, including a prerelease, but this project currently manages it separately. Untagged installs follow `latest`, so use the explicit tag when you want the prerelease channel. Install matching core and extension versions.

See the [changelog](https://github.com/TanCommerce/tancommerce/blob/main/packages/core/CHANGELOG.md) for release-specific capabilities and migration notes. The [repository](https://github.com/TanCommerce/tancommerce) contains source, examples, and issue tracking.

For detailed workspace API and marketplace guidance, see the [commerce reference](https://github.com/TanCommerce/tancommerce/blob/main/docs/commerce-reference.md). Check release notes before relying on workspace behavior in a published package.
