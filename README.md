# TanCommerce

<img src="docs-site/brand-mark.svg" width="96" height="96" alt="TanCommerce shopping bag logo" />

**Commerce for [TanStack CMS](https://github.com/TanStack/cms).**

[Documentation and starter screenshots](https://tancommerce-docs.gittech.workers.dev/)

TanCommerce is an independent commerce plugin for TanStack CMS. It builds on the CMS's schema, admin and runtime so developers can add a product catalog to a TanStack Start application and extend it with commerce workflows.

> **Stable 0.x release:** TanCommerce's public packages use the npm `latest` tag for stable releases. The separate `alpha` tag is for prereleases. The API remains pre-1.0, and some provider and marketplace paths stay capability-gated. See each package README for supported behavior and verification limits. TanCommerce is an independent project, not an official TanStack product.

> **Marketplace payments:** Multi-seller payment flows require explicit host configuration and provider-account verification. The Paystack and Flutterwave adapters have provider-specific release and verification requirements. Stripe test-mode results do not establish production settlement. See each provider guide for supported paths and remaining verification.

## Get started

To try the catalog locally, install Node.js 22.18 or newer, Git and pnpm, then run:

```bash
pnpm dlx @tancommerce/create@latest my-store
cd my-store
node scripts/prepare-cms.mjs
pnpm install
pnpm run dev
```

Open the local URL printed by the development server. The generated app uses demo products, local PGlite storage and demo staff authentication. Follow its README for the pinned versions and the steps needed before hosting. For a Stripe checkout example, use `--checkout` when creating the app and follow the [create guide](packages/create/README.md#create-a-checkout-example).

For an existing TanStack CMS app, follow the [core installation guide](docs/core-usage-reference.md#add-tancommerce-to-an-existing-cms-app). For questions or reproducible problems, use [GitHub Issues](https://github.com/TanCommerce/tancommerce/issues).

## The starter

The local reference app combines a catalog, shopper checkout and the CMS admin. These screenshots use demo data. The hosted payment is in Stripe test mode, and guest recovery uses captured test mail; no live payment or email was sent. Click a screenshot to open it at full size.

### Shopping and payment

| Storefront                                                                                                                  | Catalog                                                                                                                                   |
| --------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| [![Storefront home with the featured collection](docs-site/screenshots/catalog.png)](docs-site/screenshots/catalog.png)     | [![Published products, prices and availability](docs-site/screenshots/catalog-products.png)](docs-site/screenshots/catalog-products.png)  |
| Product detail                                                                                                              | Cart                                                                                                                                      |
| [![Product details and variants](docs-site/screenshots/product.png)](docs-site/screenshots/product.png)                     | [![Cart drawer with a demo product](docs-site/screenshots/cart.png)](docs-site/screenshots/cart.png)                                      |
| Empty checkout                                                                                                              | Checkout review                                                                                                                           |
| [![Checkout without an available cart](docs-site/screenshots/checkout-empty.png)](docs-site/screenshots/checkout-empty.png) | [![Checkout review with product image, total and email](docs-site/screenshots/checkout.png)](docs-site/screenshots/checkout.png)          |
| Stripe checkout in test mode                                                                                                | Order status                                                                                                                              |
| [![Stripe-hosted test payment form](docs-site/screenshots/stripe-checkout.png)](docs-site/screenshots/stripe-checkout.png)  | [![Successful test payment and order status](docs-site/screenshots/order-confirmation.png)](docs-site/screenshots/order-confirmation.png) |

### Guest order recovery

| Request a recovery link                                                                                                   | Open a recovery link                                                                                                            |
| ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| [![Guest order recovery request](docs-site/screenshots/recovery.png)](docs-site/screenshots/recovery.png)                 | [![Recovery link confirmation](docs-site/screenshots/recovery-link.png)](docs-site/screenshots/recovery-link.png)               |
| Recovered order                                                                                                           | No recovered order                                                                                                              |
| [![Paid demo order after recovery](docs-site/screenshots/recovered-order.png)](docs-site/screenshots/recovered-order.png) | [![Recovery without a valid order grant](docs-site/screenshots/recovered-empty.png)](docs-site/screenshots/recovered-empty.png) |

### Merchant screens

| CMS collections                                                                                                              | Product variant                                                                                                                   |
| ---------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| [![CMS products, variants and demo order](docs-site/screenshots/admin-catalog.png)](docs-site/screenshots/admin-catalog.png) | [![Product variant price and inventory editor](docs-site/screenshots/admin-variant.png)](docs-site/screenshots/admin-variant.png) |

[![Staff checkout recovery screen](docs-site/screenshots/admin-recovery.png)](docs-site/screenshots/admin-recovery.png)

For an existing CMS app, see the [core installation guide](docs/core-usage-reference.md#add-tancommerce-to-an-existing-cms-app). To run the local reference app, see the [starter guide](packages/starter/README.md). The [scaffold CLI](packages/create/README.md) is available on npm as `@tancommerce/create`.

## Add the catalog plugin

```ts validate=type group=catalog-plugin
// cms.definition.ts
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import { tancommerceDefinition } from "tancommerce/definition";

export const definition = defineCmsDefinition({
  collections: [],
  plugins: [tancommerceDefinition],
});
```

```ts validate=type group=catalog-plugin
// cms.config.ts
import { defineCms } from "@tanstack/cms-core";
import { tancommerce } from "tancommerce";

export const cms = defineCms(definition, {
  blockTypes: [],
  plugins: [tancommerce()],
});
```

In an existing app, add these plugins to your existing configuration and retain your host's storage and staff authentication. Use [`readCatalog()`](docs/core-usage-reference.md#read-the-catalog) from a server loader to read published products and variants.

## Packages

| Package                                                      | Description                                                                                            |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------ |
| [`tancommerce`](packages/core)                               | Commerce plugin, catalog, payment provider registry, experimental multi-seller workflows and mail seam |
| [`@tancommerce/create`](packages/create)                     | Standalone storefront scaffold                                                                         |
| [`@tancommerce/starter`](packages/starter)                   | Local TanStack Start reference app                                                                     |
| [`@tancommerce/min-max-quantity`](packages/min-max-quantity) | Optional product and variant quantity rules                                                            |
| [`@tancommerce/paystack`](packages/paystack)                 | Paystack provider adapter; split settlement is evidence-gated                                          |
| [`@tancommerce/flutterwave`](packages/flutterwave)           | Flutterwave v4 adapter; seller transfers are evidence-gated                                            |

## Contributing

We welcome contributors interested in commerce, TanStack CMS integrations, documentation, accessibility, testing and developer experience. See [CONTRIBUTING.md](CONTRIBUTING.md) for setup and pull request guidance and the [code of conduct](CODE_OF_CONDUCT.md) for community expectations. For help or a security report, see [support](SUPPORT.md) and the [security policy](SECURITY.md).

Read [RESUME.md](RESUME.md) for the architecture, upstream integration and contribution rules. Shared CMS improvements should stand on their own and benefit the upstream project. Keep shopper and staff identities separate, calculate prices on the server, and keep provider secrets out of CMS documents.

Requires Node `>=22.18`, Git, [Vite+](https://viteplus.dev) (`vp`) and pnpm:

```bash
vp run cms:prepare
vp install --frozen-lockfile
pnpm --dir docs-site --ignore-workspace install --frozen-lockfile
vp run ready
```

The documentation site has its own lockfile and is outside the pnpm workspace; its dependencies are needed by the repository-wide checks. `ready` runs `vp check` (oxlint/oxfmt), CMS-aligned hygiene (Sherif, Knip, Kiira), tests and build. To run the same full verification as CI, including Publint, packed-consumer and create smokes, run `sh scripts/verify.sh`. See the [starter guide](packages/starter/README.md) for demo data and Stripe test configuration. Vite+ task caching is disabled by default so setup, tests and smoke checks run on each invocation. See the [tooling evaluation](docs/tooling-evaluation.md) for the hygiene suite.

## Documentation site

The static site lives in [`docs-site`](docs-site). Build it and deploy the `dist` directory as described in the [site guide](docs-site/README.md).

## License

[MIT](LICENSE)
