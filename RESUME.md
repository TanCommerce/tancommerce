# TanCommerce — Resume Guide

Pick up where the last session stopped. Read this before continuing phase work.

## WooCommerce parity delivery goal

Complete the required WooCommerce 11.4.2 core capabilities and the separately
selected extension targets in the parity roadmap. Preserve existing checkout
and provider work. A capability is complete only when its applicable acceptance,
security, host or provider, and release evidence is recorded.

Work in `.worktrees` based on `origin/main`. Deliver more focused, verified
commits than pull requests by grouping related changes into substantial reviewable
batches. Continue independent work locally while a batch waits in the merge
queue. Avoid opening a new PR for each small change. Merge each ready batch
through the required gates, then reconcile remaining work with `origin/main`.
Keep at most one parity PR pending. Check the open PR backlog before opening
another PR. Add related commits to an existing eligible parity PR when its
scope still fits. Keep unrelated work and
release PRs separate. If the queue is backed up, continue verified commits in
the local worktree until a coherent batch is ready for review. Do not bypass
branch protection or force-push shared branches to reduce the PR count.
Track implemented, locally verified, host or provider verified, merged and
released behavior separately.

The private Product Bundles integration now has locally verified cart,
reservation, order, tax and refund allocation behavior. Local Stripe fixtures
also exercise paid settlement, authorized refunds, restocking and failure cases.
The workspace starter has opt-in bundle purchase and editing controls.
See the [checkout evidence](./docs/woocommerce-parity/m14-product-bundles-checkout.md)
for the remaining sandbox host and licensed-reference gates.

The [Stripe seller recovery sandbox run](./docs/woocommerce-parity/m09-stripe-seller-recovery-sandbox-2026-12-30.md) verified a two-seller checkout, partial refund and one recorded reversal. Bank payout, production scheduling and released-artifact verification remain open.

The [marketplace provider verification refresh](./docs/woocommerce-parity/m09-marketplace-provider-verification-2027-01-01.md) records current package verification, provider account observations, and the remaining provider acceptance gates. Public package installation succeeds, while importing core still requires the unpublished `@tanstack/cms-core@0.1.0` peer.

The 11.4.1 evidence index is historical. See the [11.4.2 evidence index](./docs/woocommerce-parity/core-11-4-2-evidence-index.json), [delta](./docs/woocommerce-parity/core-11-4-2-delta.md), [source inventory](./docs/woocommerce-parity/woo-11-4-2-source-delta.json), and [candidate source-to-row map](./docs/woocommerce-parity/woo-11-4-2-source-row-map.json) for current source reconciliation and remaining core gaps.

## What this is

**TanCommerce** — WooCommerce-class **native commerce** for [TanStack CMS](https://github.com/TanStack/cms), structured like [DashCommerce](https://github.com/emdashCommerce/dashcommerce) for EmDash.

- Install the CMS plugin as `tancommerce`. Companion packages use the `@tancommerce/*` scope.
- Stripe-first; Paystack/Flutterwave as satellite providers
- Full surface from day one (phased delivery, not a deferred MVP)
- Tooling: **latest Vite+ (`vp`) + latest pnpm** — no Bun, no Biome, no GitTech

## Parity delivery goal

Finish the approved WooCommerce core baseline and selected extension targets with
traceable acceptance evidence. Use worktrees under `.worktrees` based on
`origin/main`. Deliver more focused, verified commits than PRs by batching related
work. Keep at most one parity PR awaiting merge, and continue independent work
locally while it runs. Merge ready batches into `origin/main` through required
checks and reviews. Record implementation, local verification, provider or host
verification, merge and release separately. Keep unsupported configurations and
external evidence gaps explicit. The goal is complete only when all required
milestones and selected extensions satisfy their acceptance and claim gates.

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

The workspace implements seller-scoped quote allocations, policy and onboarding operations, Stripe marketplace transfers, Paystack payment-time split routing, Flutterwave v4 hosted checkout and a gated two-seller fulfillment-transfer path, provider webhooks, refunds, and durable recovery. Hosts must provide server-owned provider scopes, seller identity and eligibility evidence, authorization callbacks, and background recovery scheduling. Provider capabilities fail closed when required evidence or configuration is absent.

On 2026-12-27, npm's `latest` tags were `tancommerce@0.10.0`, `@tancommerce/paystack@0.2.4`, and `@tancommerce/flutterwave@0.2.4`. GitHub Release run [52151401956](https://github.com/TanCommerce/tancommerce/actions/runs/52151401956) published these packages and `@tancommerce/create@0.2.0` through the configured publisher. A temporary consumer installed the core and both adapters from npm with `--legacy-peer-deps`, and `npm audit signatures` verified registry signatures and attestations. The flag was needed because the CMS peer package is not published on npm.

On 2026-12-28, a fresh npm consumer installed published Paystack and Flutterwave `0.2.4` beside a locally packed `@tanstack/cms-core@0.1.0` from the prepared CMS tree. `npm ls --depth=0` and `tsx` imports of both adapters passed. Registry-only installation remains blocked because the CMS peer is not published.

On 2026-12-28, Changesets PR [#631](https://github.com/TanCommerce/tancommerce/pull/631) merged as `08f5d66aef2426e0b0de5047eb6915f4a53ac33f`. The public `latest` tags now resolve to `tancommerce@0.13.0`, `@tancommerce/paystack@0.3.2`, and `@tancommerce/flutterwave@0.3.2`. A clean temporary consumer installed those exact packages with plain `npm install` and passed `npm ls --depth=0`. A fresh registry consumer also confirmed the current `latest` versions install together, and `npm audit signatures` verified registry signatures and attestations. Imports still fail until the host prepares the compatible unpublished `@tanstack/cms-core@0.1.0` source peer. The exact registry metadata and tarballs for these versions passed the repository SHA-512 verifier. Release run [52301966622](https://github.com/TanCommerce/tancommerce/actions/runs/52301966622) has a failed rerun because the publisher tried to stage `@tancommerce/create@0.2.1` a second time; the original verifier had checked registry visibility before propagation completed. Release verification should run separately from publishing so retrying a registry check cannot repeat the publish step.

TanCommerce still declares `@tanstack/cms-core@0.1.0` as a peer dependency. That package is not available on npm, so a blank consumer cannot import the runtime without a compatible CMS peer. The package READMEs and [existing-host installation guide](./docs/core-usage-reference.md#add-tancommerce-to-an-existing-cms-app) tell hosts to prepare the CMS packages from the compatible source revision before installing TanCommerce. CMS package publication remains upstream-controlled.

On 2026-12-28, Changesets PR [#510](https://github.com/TanCommerce/tancommerce/pull/510) merged as `aab9c0b2f08024a9b7ba13079eee13f247600235`. Release run [52259856232](https://github.com/TanCommerce/tancommerce/actions/runs/52259856232) published `tancommerce@0.11.0`, `@tancommerce/paystack@0.3.0`, and `@tancommerce/flutterwave@0.3.0`, all with npm provenance. The release verifier initially received a cached 404 for the core package. After registry refresh, the exact package tarballs passed the repository's SHA-512 verification and a temporary consumer imported both adapters with a locally packed CMS peer. Empty-consumer registry installation still fails while `@tanstack/cms-core@0.1.0` is unpublished. The release verifier now sends `Cache-Control: no-cache` for registry reads.

Provider acceptance remains open. A read-only Paystack test-key refresh at 2026-12-28 15:02 UTC returned HTTP 200 for the subaccount list and both detailed reads. Both NGN test subaccounts remain active and unverified. Their detail records reported equal `integration` and `managed_by_integration` values, leaving zero eligible seller destinations. No marketplace payment or payout was attempted. Flutterwave's implementation and v4 contract are present, and official v4 documentation now confirms the OAuth, environment, direct-order, transfer, refund, webhook signature, acknowledgement, and documented retry surfaces. The local account still has only the v3 `FLUTTERWAVE_SECRET_KEY`, so no v4 request or account-backed Flutterwave evidence exists. A fresh Stripe test-mode acceptance passed against current main `e18ef09362f2a1d48123634101023c4ab6049472` on 2026-12-28. It completed a USD 100.00 two-seller Checkout, delivered the signed completion event with HTTP 204, read back two USD 45.00 transfers, and confirmed a full USD 100.00 refund. Two seller recoveries remained `manual_review_required`. The checked-in runner restored both test-recipient metadata values and completed its manual local outbox dispatch without reporting retries or dead letters. Automatic scheduler behavior, transfer reversal, and seller repayment remain unverified. No live payment or payout occurred. See the [current Stripe sandbox evidence](./docs/woocommerce-parity/stripe-two-seller-sandbox-2026-12-27.md), the [provider account observations](./docs/woocommerce-parity/m09-provider-account-observation-2026-12-26.md), and the [commerce provider state reference](./docs/commerce-reference.md#provider-payment-states-and-webhook-retries).

A separate hosted-checkout attempt on 2026-12-28 did not produce a confirmed TanCommerce order within the runner's ten-minute window. Stripe readback for its test Checkout Session showed `open` and `unpaid`. The runner also logged a webhook HTTP 503 whose delivery was not correlated to that session, so that attempt adds no payment, transfer, refund, or webhook acceptance evidence. After the Chrome extension panel was cleared, the fresh `e18ef093` current-main run above passed through the checked-in runner. The earlier attempt remains recorded as a failed run and is superseded by the later acceptance evidence.

Stripe's local test-mode acceptance on 2026-12-26 passed against source revision `62805739183ce3de6a0c12303fec9ddeebed61d0`, based on `origin/main`. The run completed a USD 100.00 two-seller checkout, a Stripe-signed webhook with HTTP 204, two USD 45.00 transfers, and a full USD 100.00 refund readback. Seller recovery remained `manual_review_required`; transfer reversal and seller repayment were not established. The run also logged failures from the local CMS background cron dispatcher reporting overlapping nested transactions. That warning did not prevent this checkout, webhook, transfer, or refund path, but scheduled recovery behavior remains outside this acceptance result. See the [Stripe two-seller sandbox evidence](./docs/woocommerce-parity/stripe-two-seller-refund-sandbox-2026-12-26.md) and the [provider account and package observations](./docs/woocommerce-parity/m09-provider-account-observation-2026-12-26.md). The 2026-12-24 run used a locally built CMS storage artifact from an unmerged dispatch-deferral change and remains historical evidence only.

A separate 2026-12-26 acceptance against the prepared CMS pin completed a two-seller checkout, signed webhook, two transfers, and a partial refund using manual event dispatch. It confirms that host configuration with the local starter. Automatic dispatch and deployed worker scheduling remain unverified. See the [prepared-CMS Stripe evidence](./docs/woocommerce-parity/stripe-pinned-host-manual-dispatch-2026-12-26.md).

On 2026-12-27, local Paystack checkout initialization exposed an overlapping nested CMS transaction
while persisting provider-attempt state. Core now commits the dispatching and final provider state
after the enclosing storage transaction returns, retaining revision and pending-version guards. A
two-seller Paystack checkout-start test verifies the frozen seller allocation and subaccount routing.
The complete local `ready` gate passed after this change. This does not establish Paystack sandbox
webhook, seller payout, refund, or recovery behavior.

Paystack's adapter and webhook flow are implemented. A 2026-12-14 single-item NGN 100.00 checkout and signed webhook establish only the single-merchant path. Read-only checks on 2026-12-26 returned two active NGN test subaccounts, both with `is_verified=false`. Keep marketplace split routing disabled until two eligible test sellers pass same-account checkout, signed notification, settlement, refund, and recovery scenarios. See the [current provider account observations](./docs/woocommerce-parity/m09-provider-account-observation-2026-12-26.md).

On 2026-12-27, a new test-mode NGN 100.00 Paystack hosted checkout completed and Paystack's
transaction verification endpoint reported `success` for the exact reference and amount. No valid
signed webhook was observed and the TanCommerce order stayed pending. This confirms the provider
charge only. It does not change the two-seller gate or the requirement for eligible verified
subaccounts.

On 2027-01-01, with explicit sandbox authorization, the current Paystack checkout harness completed
another NGN 100.00 hosted test payment. Paystack transaction verification returned HTTP 200 with
`status=success`, `amount=10000`, `currency=NGN`, and `domain=test`. TanCommerce remained pending
because no signed webhook reached the temporary local endpoint. An authorized NGN 50.00 test refund
request was accepted and read back as `pending`, so it is not counted as a completed refund. The
NGN test subaccount remained active but unverified. The temporary HTTPS tunnel and local checkout
artifacts were removed. These results establish a single-merchant provider charge and pending refund
only. They do not establish order settlement, signed notification, a marketplace split, or seller
recovery. The focused Paystack suite passed 69 tests. Flutterwave still has only v3 credentials in
the local configuration and lacks the v4 OAuth pair required by the marketplace spec. See the
[dated Paystack and Flutterwave sandbox evidence](./docs/woocommerce-parity/m09-paystack-flutterwave-checkout-initiation-2027-01-01.md).

Flutterwave support targets v4 OAuth. The available `FLUTTERWAVE_SECRET_KEY` is v3-only; no v4 OAuth pair is configured and no v4 request was made with that credential. Keep Flutterwave seller transfers disabled until one v4 sandbox account proves seller ownership, sender funding, two-seller fulfillment payouts, notification, refund, and recovery behavior. The provider-backed acceptance gates for Paystack and Flutterwave remain open. See the [current provider account observations](./docs/woocommerce-parity/m09-provider-account-observation-2026-12-26.md).

A focused static security review of checkout, provider, webhook, marketplace, and staff/seller access code found no confirmed reachable vulnerability. It did not assess deployed configuration; the managed diff scanner could not start in the current worktree. Keep authorization, raw-body signature verification, replay protection, durable provider-call recovery, and manual review of uncertain seller recovery as release requirements.

The create CLI can build a checkout candidate using an explicitly selected local core tarball; its default template pins the catalog-only `tancommerce@0.1.0-alpha.0`. Rechecked on 14 December 2026, npm tags `alpha` to `tancommerce@0.1.0-alpha.2` and `@tancommerce/create@0.1.0-alpha.2`, while both `latest` tags remain at `0.1.0-alpha.0`. The published creator alpha.2 checkout template still pins core alpha.1, and its generated-project smoke failed the private-order generic-read assertion. The local creator candidate now pins core alpha.2 and has a patch changeset; its registry-core checkout smoke passed. The representative existing-host T014 test also passed at worktree `a16568c`; it verifies local host composition, not the unpublished next creator artifact. Separate T013 evidence covers Stripe test-mode outcomes. No provider calls or package publication occurred during this recheck.

## Progress snapshot

| Phase                                                             | State                                                                                                                 |
| ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| 1 Scaffold (monorepo, core shell, stubs, money, payment registry) | **done**                                                                                                              |
| 2 Catalog                                                         | alpha                                                                                                                 |
| 3 Cart ops                                                        | private cart and optional quantity rules                                                                              |
| 4 Pricing pipeline (coupons / shipping / tax)                     | trusted adjustment hook; complete pipeline pending                                                                    |
| 5 Checkout + Stripe + raw-body webhooks + inventory decrement     | workspace checkout; test-mode marketplace also verified                                                               |
| 6 Customers + portal                                              | todo                                                                                                                  |
| 7 Subscriptions + dunning                                         | todo                                                                                                                  |
| 8 Digital downloads                                               | todo                                                                                                                  |
| 9 Reviews                                                         | todo                                                                                                                  |
| 10 Stripe Connect                                                 | experimental marketplace transfers; test-mode verified                                                                |
| 11 Abandoned cart                                                 | todo; paid guest order recovery implemented separately                                                                |
| 12 Admin UI (`adminRoutes` + primitives)                          | todo                                                                                                                  |
| 13 Storefront Start components                                    | todo                                                                                                                  |
| 14 Transactional email (injected mail adapter)                    | todo                                                                                                                  |
| 15 Reports                                                        | todo                                                                                                                  |
| 16 Install / seed DX                                              | catalog preview                                                                                                       |
| 17 Tests (expand seam suite)                                      | workspace, package consumer and PostgreSQL coverage                                                                   |
| 18 Create CLI + starter app                                       | published catalog CLI; local checkout candidate                                                                       |
| 19 Gateway packages (Paystack / Flutterwave)                      | core 0.16.3, adapters 0.3.8 published. Install and package checks pass. CMS peer and provider acceptance remain open. |
| 20 Marketplace payments                                           | experimental workspace support; provider acceptance open                                                              |

The quantity extension validates product and variant minimums, maximums and purchase multiples. Checkout confirmation coordinates with CMS rule edits using PostgreSQL transaction and collection locks; unsupported storage fails closed. The published `@tancommerce/min-max-quantity@0.1.0-alpha.4` requires `tancommerce >=0.1.0-alpha.11`. Both current core tags satisfy that peer requirement. The `latest` tag points to `0.11.0`, and `alpha` points to `0.1.0-alpha.15`. See the [extension guide](./packages/min-max-quantity/README.md).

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

| Package                         | Role                                                                 |
| ------------------------------- | -------------------------------------------------------------------- |
| `tancommerce`                   | Catalog and private checkout runtime                                 |
| `@tancommerce/create`           | Published catalog scaffold and local candidate CLI                   |
| `@tancommerce/starter`          | Private reference storefront with checkout                           |
| `@tancommerce/min-max-quantity` | Optional product and variant quantity rules                          |
| `@tancommerce/paystack`         | Published Paystack adapter on stable `latest` and `alpha` tags       |
| `@tancommerce/flutterwave`      | Published Flutterwave v4 adapter on stable `latest` and `alpha` tags |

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
