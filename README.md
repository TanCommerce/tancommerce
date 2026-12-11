# TanCommerce

**WooCommerce-class native commerce for [TanStack CMS](https://github.com/TanStack/cms).**

TanCommerce is an external plugin that builds on TanStack CMS's schema, admin, and runtime for Stripe-first checkout, cart, orders, subscriptions, shipping, tax, and Stripe Connect. Its CMS integration follows the [upstream ecommerce starter](https://github.com/TanStack/cms/tree/main/starters/ecommerce-storefront) and the [integration roadmap](./RESUME.md).

For the catalog alpha, see the [package installation guide](./packages/core/README.md#install-the-alpha).

```ts
// cms.definition.ts
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import { tancommerceDefinition } from "tancommerce/definition";

export const definition = defineCmsDefinition({
  collections: [],
  plugins: [tancommerceDefinition],
});
```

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

## Packages

| Package                                              | Description                                                       |
| ---------------------------------------------------- | ----------------------------------------------------------------- |
| [`tancommerce`](./packages/core)                     | Commerce plugin (collections, money, payment registry, mail seam) |
| [`@tancommerce/create`](./packages/create)           | Standalone storefront scaffold, available from a local build      |
| [`@tancommerce/starter`](./packages/starter)         | Local TanStack Start catalog and CMS admin reference app          |
| [`@tancommerce/paystack`](./packages/paystack)       | Paystack provider (stub)                                          |
| [`@tancommerce/flutterwave`](./packages/flutterwave) | Flutterwave provider (stub)                                       |

## Development

Requires Node `>=22.18` and [Vite+](https://viteplus.dev) (`vp`) with pnpm.

```bash
vp run cms:prepare
vp install
vp run ready   # check + test + build
```

Vite+ task caching is disabled by default so setup, tests, and smoke checks run on each
invocation. The pre-push hook uses Node 22 and runs the same preparation, install,
`ready`, and starter smoke commands as CI.

## Status

The catalog alpha supports products, variants, prices, and availability on TanStack CMS. See [`RESUME.md`](./RESUME.md) for the remaining commerce phases.

## License

MIT
