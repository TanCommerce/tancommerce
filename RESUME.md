# TanCommerce — Resume Guide

Pick up where the last session stopped. Read this before continuing phase work.

## What this is

**TanCommerce** — WooCommerce-class **native commerce** for [TanStack CMS](https://github.com/TanStack/cms), structured like [DashCommerce](https://github.com/emdashCommerce/dashcommerce) for EmDash.

- Install the CMS plugin as `tancommerce`. Companion packages use the `@tancommerce/*` scope.
- Stripe-first; Paystack/Flutterwave as satellite providers
- Full surface from day one (phased delivery, not a deferred MVP)
- Tooling: **latest Vite+ (`vp`) + latest pnpm** — no Bun, no Biome, no GitTech

## Working with TanStack CMS

- **Reuse.** Check upstream `main`, its [ecommerce starter](https://github.com/TanStack/cms/tree/main/starters/ecommerce-storefront), and its [architecture](https://github.com/TanStack/cms/blob/main/docs/architecture/seams.md) before designing a feature. Use the CMS's public collection, operation, storage, media, and admin APIs. Use its route integration and public UI primitives for custom screens. Keep CMS staff and host-app shoppers as separate actors.
- **Contribute upstream.** Check the [starter's scope](https://github.com/TanStack/cms/blob/main/docs/getting-started/starter-scope.md), roadmap, open issues, and open or draft PRs. Propose shared CMS fixes and starter improvements that benefit upstream users independently of TanCommerce. Keep changes small and include an acceptance test for the CMS behavior being exercised.
- **Extend in TanCommerce.** Package the commerce behavior the CMS and starter leave to the application, including cart ownership, pricing, Stripe checkout, inventory, and order workflows. Let the host choose shopper auth, storage, and route placement. Keep integrations behind the plugin's definition and runtime boundaries.

## CMS documentation by task

Before changing a boundary, consult the relevant docs and starter; compare guidance with the
public exports, source, and behavior at the pinned CMS revision. Check current upstream `main`
for later changes, and record the exact revision used for compatibility evidence.

| Task                                                              | Upstream reference                                                                                                                                                                                                                                                                                              |
| ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Model catalog or other collections                                | [Collections and fields](https://github.com/TanStack/cms/blob/main/docs/schema/collections-and-fields.md), [Data layer](https://github.com/TanStack/cms/blob/main/docs/architecture/data-layer.md)                                                                                                              |
| Define operations or expose HTTP, typed-client, or agent surfaces | [Operations registry](https://github.com/TanStack/cms/blob/main/docs/mcp/operations-registry.md), [CMS client](https://github.com/TanStack/cms/blob/main/docs/api/cms-client.md)                                                                                                                                |
| Authorize shoppers, staff, agents, or tenants                     | [Actor model](https://github.com/TanStack/cms/blob/main/docs/architecture/actors.md), [Authentication](https://github.com/TanStack/cms/blob/main/docs/architecture/authentication.md), [Architecture seams](https://github.com/TanStack/cms/blob/main/docs/architecture/seams.md)                               |
| Build staff screens                                               | [Core API by task](https://github.com/TanStack/cms/blob/main/docs/getting-started/core-api-tour.md), [React UI API](https://github.com/TanStack/cms/blob/main/docs/api/cms-ui-react.md)                                                                                                                         |
| Integrate an existing host or storage                             | [Storage](https://github.com/TanStack/cms/blob/main/docs/architecture/storage.md), [Routes in a package](https://github.com/TanStack/cms/blob/main/docs/architecture/routes-in-a-package.md)                                                                                                                    |
| Choose editorial review or trusted commerce writes                | [Review queue](https://github.com/TanStack/cms/blob/main/docs/agents/review-queue.md), [Events and hooks](https://github.com/TanStack/cms/blob/main/docs/architecture/events-and-hooks.md), [Ecommerce integration](https://github.com/TanStack/cms/blob/main/starters/ecommerce-storefront/CMS-INTEGRATION.md) |

## Catalog milestone

The catalog alpha builds TanStack CMS `main` at `41e86d5baadbfb75f15354a5ce45a790b9bb54e6`. It uses upstream definition and runtime imports, the CMS admin for authoring, and PGlite for local storage. See the [starter instructions](./packages/starter/README.md) for the staff-to-storefront flow.

`cms:prepare` applies a temporary content-page theme patch from [TanStack CMS PR #81](https://github.com/TanStack/cms/pull/81). Remove `cms-content-theme.patch` and its application when the CMS pin includes the merged fix, then recheck light and dark admin views.

The storefront reads published products and active, published variants. The catalog-only definition excludes transactional collections; the workspace checkout opts into private cart and checkout operations. Keep verifying privacy against the CMS public read path, which can include published documents despite collection-level read rules.

The [starter](./packages/starter/README.md) has an optional demo catalog, and the [create CLI](./packages/create/README.md) builds a standalone app with pinned package versions. See the [core installation guide](./docs/core-usage-reference.md#add-tancommerce-to-an-existing-cms-app) for the definition/runtime integration.

## Checkout and recovery milestone

The workspace implements owner-scoped carts, server-priced quotes and stock holds, Stripe-hosted checkout, signed raw-body webhooks, payment settlement and inventory updates. Shoppers can check persisted status and explicitly cancel an unpaid checkout; authorized staff can inspect and retry settlement or fulfillment exceptions. Shipping, tax, and discount adjustments can be supplied by trusted host code; a complete pricing pipeline is still pending. See the [core checkout requirements](./docs/core-usage-reference.md#checkout-requirements) and [starter setup](./packages/starter/README.md#enable-checkout).

Guest order recovery uses a host-provided mail adapter, HTTPS origin, and separate server secret. The workspace starter includes a request and one-order redemption flow. A production-built generated candidate was verified in a browser through a temporary public HTTPS tunnel with real email delivery and simulated payment evidence; replay was rejected. Separately, Stripe test-mode hosted checkout, webhook settlement, and a retryable card decline were exercised. Neither check proves a live payment or deployed storefront recovery flow.

The starter's default remains single-tenant, platform-owned checkout. The workspace now also contains an experimental, opt-in marketplace layer. Hosted use requires transactional PostgreSQL storage and host-provided staff and shopper authentication; PGlite supports local development.

## Marketplace payments milestone

The workspace implements seller-scoped quote allocations, policy and onboarding operations, Stripe marketplace transfers, Paystack payment-time split routing, Flutterwave v4 hosted checkout and a gated two-seller fulfillment-transfer path, provider webhooks, refunds, and durable recovery. Hosts must provide server-owned provider scopes, seller identity and eligibility evidence, authorization callbacks, and background recovery scheduling. Provider capabilities fail closed when required evidence or configuration is absent. The marketplace APIs are included in published `tancommerce@0.1.0-alpha.11`, `@tancommerce/paystack@0.1.0-alpha.5`, and `@tancommerce/flutterwave@0.1.0-alpha.5`. The same GitHub Actions release published `@tancommerce/create@0.1.0-alpha.6` and `@tancommerce/min-max-quantity@0.1.0-alpha.4` in run [49927720275](https://github.com/TanCommerce/tancommerce/actions/runs/49927720275). npm Trusted Publishing is configured for these five packages through `.github/workflows/release.yml`, and only its publish job receives the OIDC token. npm metadata confirms SLSA provenance attestations for all five releases. The published Paystack and Flutterwave alpha.5 tarballs were checked and both READMEs install their matching alpha.5 versions. Their npm `alpha` tags now point to alpha.5. The core, Create, and Min-Max Quantity `alpha` tags point to alpha.11, alpha.6, and alpha.4. The `latest` tags remain on older prereleases, so use `@alpha` or pin compatible versions explicitly. Earlier core alpha.8 and adapter alpha.2 artifacts were published through the local npm CLI without provenance. Provider-account evidence remains open for Paystack split settlement and Flutterwave v4 seller transfers.

Stripe's local test-mode acceptance passed on 14 December 2026: a USD 100.00 two-seller checkout, an authentic signed completion event, two USD 45.00 transfers, and a full USD 100.00 refund confirmed by Stripe readback. The durable refund state remained `observed` and required manual seller recovery for both allocations; the transfer records were not reversed. This is test-mode evidence only and does not prove bank settlement, production behavior, or seller identity beyond the synthetic test bindings.

Paystack's adapter and webhook flow are implemented. A previous test recorded a single-item NGN 100.00 checkout and signed webhook. On 14 December 2026, the configured test key passed read-only account list and detail checks (HTTP 200) and returned two active NGN test subaccounts; both report `verified=false`. No two-seller checkout, split settlement, refund, or recovery acceptance has been established for these accounts. Keep seller split acceptance gated until two eligible test sellers pass the same-account checkout, notification, settlement, refund, and recovery scenarios.

Flutterwave support targets v4 OAuth. The available `FLUTTERWAVE_SECRET_KEY` is v3-only; no v4 OAuth pair is configured and no v4 request was made with that credential. Keep Flutterwave seller transfers disabled until one v4 sandbox account proves seller ownership, sender funding, two-seller fulfillment payouts, notification, refund, and recovery behavior. The provider-backed acceptance gates for Paystack and Flutterwave remain open.

A focused static security review of checkout, provider, webhook, marketplace, and staff/seller access code found no confirmed reachable vulnerability. It did not assess deployed configuration; the managed diff scanner could not start in the current worktree. Keep authorization, raw-body signature verification, replay protection, durable provider-call recovery, and manual review of uncertain seller recovery as release requirements.

The create CLI can build a checkout candidate using an explicitly selected local core tarball; its default template pins the catalog-only `tancommerce@0.1.0-alpha.0`. Rechecked on 14 December 2026, npm tags `alpha` to `tancommerce@0.1.0-alpha.2` and `@tancommerce/create@0.1.0-alpha.2`, while both `latest` tags remain at `0.1.0-alpha.0`. The published creator alpha.2 checkout template still pins core alpha.1, and its generated-project smoke failed the private-order generic-read assertion. The local creator candidate now pins core alpha.2 and has a patch changeset; its registry-core checkout smoke passed. The representative existing-host T014 test also passed at worktree `a16568c`; it verifies local host composition, not the unpublished next creator artifact. Separate T013 evidence covers Stripe test-mode outcomes. No provider calls or package publication occurred during this recheck.

## Progress snapshot

| Phase                                                             | State                                                                                                  |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| 1 Scaffold (monorepo, core shell, stubs, money, payment registry) | **done**                                                                                               |
| 2 Catalog                                                         | alpha                                                                                                  |
| 3 Cart ops                                                        | private cart and optional quantity rules                                                               |
| 4 Pricing pipeline (coupons / shipping / tax)                     | trusted adjustment hook; complete pipeline pending                                                     |
| 5 Checkout + Stripe + raw-body webhooks + inventory decrement     | workspace checkout; test-mode marketplace also verified                                                |
| 6 Customers + portal                                              | todo                                                                                                   |
| 7 Subscriptions + dunning                                         | todo                                                                                                   |
| 8 Digital downloads                                               | todo                                                                                                   |
| 9 Reviews                                                         | todo                                                                                                   |
| 10 Stripe Connect                                                 | experimental marketplace transfers; test-mode verified                                                 |
| 11 Abandoned cart                                                 | todo; paid guest order recovery implemented separately                                                 |
| 12 Admin UI (`adminRoutes` + primitives)                          | todo                                                                                                   |
| 13 Storefront Start components                                    | todo                                                                                                   |
| 14 Transactional email (injected mail adapter)                    | todo                                                                                                   |
| 15 Reports                                                        | todo                                                                                                   |
| 16 Install / seed DX                                              | catalog preview                                                                                        |
| 17 Tests (expand seam suite)                                      | workspace, package consumer and PostgreSQL coverage                                                    |
| 18 Create CLI + starter app                                       | published catalog CLI; local checkout candidate                                                        |
| 19 Gateway packages (Paystack / Flutterwave)                      | adapter alpha.5 published through GitHub; published install guides verified; provider evidence pending |
| 20 Marketplace payments                                           | experimental core alpha; provider acceptance open                                                      |

The quantity extension validates product and variant minimums, maximums and purchase multiples. Checkout confirmation coordinates with CMS rule edits using PostgreSQL transaction and collection locks; unsupported storage fails closed. The published `@tancommerce/min-max-quantity@0.1.0-alpha.4` requires `tancommerce >=0.1.0-alpha.11`. The core npm `latest` tag remains on alpha.2, so select the `alpha` tag or pin a compatible version explicitly. See the [extension guide](./packages/min-max-quantity/README.md).

## Immutable rules

1. Money is `{ currency, amount }` with **integer minor units**. Cross-currency arithmetic throws. No FX.
2. Cart prices from the client are **never trusted** — re-price server-side at checkout.
3. Webhooks: **raw body** → verify signature → idempotent upsert → side effects.
4. Cart/checkout/refund writes are trusted server ops — **not** the agent review queue.
5. Carts/orders/customers use **private** access — never anonymously `list`-able.
6. Staff CMS auth ≠ shopper actors (`auth.getUser` BYO). Core stays auth-agnostic.
7. Stripe secrets from **env**, not public CMS fields.
8. Definition entry (`tancommerce/definition`) must stay free of server/engine imports.
9. Use public CMS imports and update the tested upstream revision through `cms:prepare`.

## Packages

| Package                         | Role                                                |
| ------------------------------- | --------------------------------------------------- |
| `tancommerce`                   | Catalog and private checkout runtime                |
| `@tancommerce/create`           | Published catalog scaffold and local candidate CLI  |
| `@tancommerce/starter`          | Private reference storefront with checkout          |
| `@tancommerce/min-max-quantity` | Optional product and variant quantity rules         |
| `@tancommerce/paystack`         | Published Paystack adapter on the `alpha` tag       |
| `@tancommerce/flutterwave`      | Published Flutterwave v4 adapter on the `alpha` tag |

## Host install (target DX)

```ts
// cms.definition.ts
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import { tancommerceDefinition } from "tancommerce/definition";

export const definition = defineCmsDefinition({
  collections: [],
  plugins: [tancommerceDefinition],
});

// cms.config.ts
import { defineCms } from "@tanstack/cms-core";
import { tancommerce } from "tancommerce";
import { definition } from "./cms.definition";

export const cms = defineCms(definition, {
  blockTypes: [],
  plugins: [tancommerce()],
  // Configure auth.getUser for CMS staff. The host handles shopper auth.
});
```

Provider credentials are server-only. Stripe uses `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET`; Paystack uses its server API key and webhook signing secret; Flutterwave v4 requires `FLUTTERWAVE_CLIENT_ID`, `FLUTTERWAVE_CLIENT_SECRET`, and `FLUTTERWAVE_WEBHOOK_SECRET`. The v3 `FLUTTERWAVE_SECRET_KEY` cannot authenticate v4.
