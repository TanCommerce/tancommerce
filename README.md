# TanCommerce

**Commerce for [TanStack CMS](https://github.com/TanStack/cms).**

[Documentation and starter screenshots](https://tancommerce-docs.gittech.workers.dev/)

TanCommerce is an independent commerce plugin for TanStack CMS. It builds on the CMS's schema, admin and runtime so developers can add a product catalog to a TanStack Start application and extend it with commerce workflows.

> **Early development:** `tancommerce@0.1.0-alpha.0` is a catalog alpha. Cart, Stripe checkout, order recovery and related workflows exist in the current workspace and are not part of that published alpha. TanCommerce is not an official TanStack product.

## The starter

The local reference app combines a catalog with the CMS admin. These screenshots show the current starter with demo data; the checkout screenshot shows an empty cart.

![Starter catalog with demo products, prices and availability](docs-site/screenshots/catalog.jpg)

| Checkout                                                           | Guest order recovery                                             |
| ------------------------------------------------------------------ | ---------------------------------------------------------------- |
| ![Checkout with an empty cart](docs-site/screenshots/checkout.jpg) | ![Guest order recovery form](docs-site/screenshots/recovery.jpg) |

For the catalog alpha, see the [installation guide](packages/core/README.md#install-the-alpha). To run the local reference app, see the [starter guide](packages/starter/README.md). The [scaffold CLI](packages/create/README.md) is available from a local build and is pending its first release.

## Add the catalog plugin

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

In an existing app, add these plugins to your existing configuration and retain your host's storage and staff authentication. Use [`readCatalog()`](packages/core/README.md#read-the-catalog) from a server loader to read published products and variants.

## Packages

| Package                                            | Description                                                       |
| -------------------------------------------------- | ----------------------------------------------------------------- |
| [`tancommerce`](packages/core)                     | Commerce plugin, catalog, payment provider registry and mail seam |
| [`@tancommerce/create`](packages/create)           | Standalone storefront scaffold, available from a local build      |
| [`@tancommerce/starter`](packages/starter)         | Local TanStack Start reference app                                |
| [`@tancommerce/paystack`](packages/paystack)       | Paystack provider stub                                            |
| [`@tancommerce/flutterwave`](packages/flutterwave) | Flutterwave provider stub                                         |

## Contributing

We welcome contributors interested in commerce, TanStack CMS integrations, documentation, accessibility, testing and developer experience. Open an issue to discuss substantial changes before starting, or propose a focused pull request for a fix or improvement.

Read [RESUME.md](RESUME.md) for the architecture, upstream integration and contribution rules. Shared CMS improvements should stand on their own and benefit the upstream project. Keep shopper and staff identities separate, calculate prices on the server, and keep provider secrets out of CMS documents.

Requires Node `>=22.18`, Git, [Vite+](https://viteplus.dev) (`vp`) and pnpm:

```bash
vp run cms:prepare
vp install
vp run ready
```

`ready` runs the repository's checks, tests and build. See the [starter guide](packages/starter/README.md) for demo data and Stripe test configuration. Vite+ task caching is disabled by default so setup, tests and smoke checks run on each invocation.

## Documentation site

The static site lives in [`docs-site`](docs-site). To deploy it to the `tancommerce-docs` Cloudflare Worker, run `cf deploy .` from that directory.

## License

[MIT](LICENSE)
