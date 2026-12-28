# TanCommerce

TanCommerce adds a product catalog to a TanStack CMS app. Staff publish products and variants in the CMS admin. Storefronts can read their SKUs, prices in minor units, and stock availability through `tancommerce/catalog`.

The workspace catalog supports USD, EUR, GBP, NGN, GHS, KES, and ZAR. The 0.x core contains opt-in multi-vendor payment
APIs, with Paystack and Flutterwave provided as separate adapters. Stripe two-seller checkout passed
a local test-mode acceptance flow. Paystack split
settlement and Flutterwave v4 seller transfers remain gated on account-specific provider evidence.
Flutterwave's documented v4 API shapes are implemented, but v4 OAuth sandbox acceptance is still
open. The core and provider adapters use stable 0.x package versions. Payment availability depends
on the selected provider and account; see each adapter's capability and verification notes before
enabling a payment path.

## Install the 0.x release

Use Node 22.18+ with Git and pnpm. Follow the [core installation guide](core-usage-reference.md#add-tancommerce-to-an-existing-cms-app) for an existing CMS app. It builds the CMS revision required by the selected core release and explains how to share that runtime with the host. For a published checkout starter, follow the [creator guide](../packages/create/README.md).

Install only the provider adapters your server uses after installing the compatible core package. See the [Paystack guide](../packages/paystack/README.md) and [Flutterwave guide](../packages/flutterwave/README.md) for account setup, capability gates, webhooks, recovery, and provider-specific verification limits.

## Add the plugin

TanCommerce composes through two public package seams. Import
`tancommerce/definition` while building the CMS definition, then register
`tancommerce()` in the host's server runtime. The host continues to own staff
authentication, shopper and guest identity, storage, route placement, deployment,
and secret delivery. The reference starter demonstrates one setup; these choices
are not imposed by the core package.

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

Generic public CMS reads of `product_variant` redact raw variant fields, including SKU, parent, price and inventory. Use `readCatalog()` for shopper-visible variant data; existing clients that read those fields directly from the generic CMS API need to migrate. Authorized CMS readers retain access within their collection scope. The pinned CMS can still reveal the IDs and existence of published variant documents even when their parents are unpublished, so this does not establish complete parent-dependent visibility.

Single-store paid and zero-total orders send a plain-text customer confirmation only after the saved order matches its consumed checkout reservation on status, amount, and currency. A separate completion notice is sent when host-authorized staff transitions an eligible single-store order to `fulfilled`. Completion mail uses persisted order and payment evidence, and marketplace orders are excluded. Both handlers use the pinned TanStack CMS [document-event API](https://github.com/TanStack/cms/blob/41e86d5baadbfb75f15354a5ce45a790b9bb54e6/docs/architecture/events-and-hooks.md) for up to ten retries with stable adapter idempotency keys. Completion mail includes the order number and completion status, without item details or shipment tracking. Hosts must configure a mail adapter and enable CMS event dispatch. Adapter acceptance does not establish inbox delivery. Refund, cancellation, account, password-reset mail, merchant email configuration, templates, and released artifacts remain unverified. These are bounded subsets of WooCommerce 11.3.2 [order email notifications](https://woocommerce.com/document/configuring-woocommerce-settings/emails/). They do not complete M12 or M08.

In stable `0.1.0` and the current workspace, each variant tracks inventory by default, including existing variants without an explicit setting. To sell without a quantity limit, turn off **Track inventory** and set **Stock status when inventory is not tracked** to `in_stock`. Set it to `out_of_stock` to make the variant unavailable. Set it to `on_backorder` to let shoppers purchase without tracked quantity and include `onBackorder: true` in the public catalog variant. The starter shows “On backorder” on the product detail page. This follows WooCommerce's manual stock status behavior, which displays the notice on the product page when stock is not tracked. This manual signal does not add notices to the cart, checkout, order, or email. Managed-stock backorder policies are supported for single-store checkout. A `notify` policy queues a private shopper email only after a persisted order records the reserved backordered quantity and the checkout has a valid saved email. The notice lists products and quantities and does not estimate dispatch time. Sending requires a host mail adapter and active CMS event and scheduled-handler dispatch. The `allow` policy, missing email, and untracked manual `on_backorder` status do not send shopper email. A successful adapter return confirms adapter acceptance only, and a duplicate remains possible if a provider accepts the message before a worker fails and the adapter ignores the idempotency key. See the official [product editor settings](https://woocommerce.com/document/managing-products/product-editor-settings/) and the pinned [`WC_Product` backorder behavior](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/abstracts/abstract-wc-product.php). Untracked variants do not consume stock at payment; tracked variants continue to use checkout reservations. A saved manual status does not override tracked quantity if inventory tracking is later enabled. If tracking is enabled during an existing checkout, its hold counts against the newly tracked quantity and fulfillment may require staff attention if there is insufficient stock. Parent-managed shared inventory, backordered-quantity fulfillment or refund/restock, expected restock dates, marketplace backorders, and host inbox or released-artifact verification remain unsupported. The initial catalog-only prerelease did not include these settings.

```ts
import { readCatalog } from "tancommerce/catalog";

const products = await readCatalog();
const matching = await readCatalog({ search: "mug" });
```

Search matches product titles, descriptions and active published variant SKUs without regard to case. It trims surrounding whitespace and returns the full set of visible variants on each matching product. The current implementation reads the complete public catalog before filtering, so hosts with large catalogs should account for this until indexed search and paging are available. Attribute filters are not yet supported.

### Grouped products

The workspace adds **Grouped** as a product type with an ordered **Grouped products** relation. In `readCatalog()`, a published group has no purchasable parent variants and includes `groupedChildren` in the saved order. Each child contains only its public product details and published active variants. Unpublished, unsupported, or unpurchasable children are omitted. A group with no eligible children remains visible with an empty `groupedChildren` array. Generic public CMS reads redact the raw child relation. The starter renders child variants as ordinary cart lines; checkout and recovery continue to use the child variant's server-derived price and product ID. The cart and quote paths reject retained parent variants after a product is changed to **Grouped**.

This workspace behavior has local CMS and storefront tests. A released core/starter pair and production-host verification are still required before describing grouped-product support as released or production verified. The catalog projection currently resolves child relationships from a full catalog read, and this does not promise indexed behavior for large catalogs.

For a stable page of results, call `browseCatalog({ page: 1, pageSize: 20, order: "title-asc", search: "mug" })` from `tancommerce/catalog`. It applies the same public search and optional `categoryId` and `tagId` filters before sorting, then returns `items`, `total`, `page`, `pageSize`, and `pageCount`. Use `title-desc` for descending titles; product IDs break ties in ascending order. Use `rating` to sort by approved review average descending, review count descending, then product ID descending. `browseCatalog` includes a `ratingSummary` on its returned page items, and `readCatalogProduct(id)` includes it for one published product. The summary contains the average and count of published, approved reviews. Review text is not exposed. Canonical digit-only IDs use numeric descending order and sort before opaque IDs, whose tie-break is lexical descending. The starter shows the average and review count on catalog cards and product detail pages with an accessible rating label. Empty results have a page count of zero, and a page past the end returns no items. Page and page size must be positive safe integers; invalid values and unsupported orders throw. The result is stable for an unchanged catalog, but additions or edits between requests can shift offset pages. This implementation still reads and sorts the entire public catalog in memory for rating ordering, and does not yet offer indexed paging, popularity, latest, relevance, or merchant-defined ordering.

Rating sorting follows WooCommerce 11.3.2 [`WC_Query`](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/class-wc-query.php#L3748-L3754) ordering by average rating, rating count, and product ID, and its [product reviews guidance](https://woocommerce.com/document/product-reviews/), checked on 2026-12-18. TanCommerce reads only approved, published review aggregates for products already selected for the public catalog. The CMS [field-level access rules](https://github.com/TanStack/cms/blob/main/docs/schema/collections-and-fields.md) keep review content and moderation state private. Shopper submission, verified-owner eligibility, replies, and the global or per-product review settings remain outside this implementation.

### Product categories

The workspace definition registers a **Product Categories** collection for CMS staff. A category has a name, slug and optional parent, and a product can reference multiple categories. Publish categories and products through the host's normal CMS authoring flow.

```ts
import { readCatalog, readCatalogCategories } from "tancommerce/catalog";

const categories = await readCatalogCategories();
const cups = await readCatalog({ categoryId: "cups", search: "mug" });
```

Category lists include only published categories. Filtering a published category includes its published descendants. An unknown or unpublished category returns no products. Categories whose parent is unpublished do not expose that parent ID in the public list. Existing products without categories remain visible in an unfiltered catalog. Reads terminate if stored parent links form a cycle; authoring validation to prevent cycles remains outstanding. The workspace checkout starter offers category navigation when the installed core supports these APIs. A compatible release is required to use them in a published starter.

The generic public CMS endpoints redact raw category and parent references because those fields can reference unpublished documents. The catalog APIs resolve those fields only for records already visible to the public and expose only published category relationships. Category filtering currently performs additional per-record reads, so indexed category browsing remains outstanding for larger stores.

### Product tags

The workspace definition registers a **Product Tags** collection. Staff can publish tags and assign multiple tags to products through the host CMS. Storefronts can read published tags and filter by their ID:

```ts
import { readCatalog, readCatalogTags } from "tancommerce/catalog";

const tags = await readCatalogTags();
const ceramics = await readCatalog({ tagId: "ceramic", categoryId: "cups" });
```

Tag and category filters intersect with each other and with search. Unknown or unpublished tags return no products; products without tags remain visible in an unfiltered catalog. Public CMS reads redact raw tag links because they can refer to unpublished documents. Tag filtering reads the full catalog and performs additional per-product reads; indexed filtering and released-artifact verification remain outstanding. The workspace checkout starter offers a tag selector with a compatible core.

### Product brands and coupon eligibility

The workspace defines a native **Product Brands** collection, and the product editor can assign multiple brands. Product brand assignments are private product fields. Public catalog projections do not expose those assignments, and there is no TanCommerce storefront brand-filter API in this slice. Core uses the current server-side assignments to evaluate coupon rules. Staff can select included and excluded brands on a coupon through the TanStack CMS-generated form. The tagged [WooCommerce 11.3.2 brand coupon implementation](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/class-wc-brands-coupons.php) filters percentage and fixed-product lines by brand. For fixed-cart coupons, an included brand must appear, any excluded brand rejects the coupon, and the cart discount is then allocated across all cart lines. Brand assignment changes invalidate an already reviewed coupon quote. This covers coupon eligibility and the shared catalog relation only. It does not claim full WooCommerce Brands extension parity, including brand archives, product display, import, or other hook-based behavior. Marketplace coupon allocation and released-package verification remain outstanding.

### External products

In the workspace version, staff can choose **External** as the product type and provide an absolute HTTP or HTTPS destination without embedded credentials. A button label is optional and defaults to **Visit product**. Enable the display price and select a supported currency to show an informational amount in minor units; the numeric field defaults to zero, so enabling the setting with zero explicitly displays a zero price. With the setting disabled, no amount is shown. The host does not fetch the destination.

Published external products appear in the catalog even without variants. Their `variants` array is always empty, including when old variant records remain; compatible consumers can render the validated `external` projection. A malformed legacy destination is not exposed and produces an unavailable action. Generic public CMS reads redact the raw destination and related staff fields. External items cannot be newly added or confirmed through local checkout. A cart line added before conversion can be removed; an already confirmed attempt follows its accepted price snapshot and existing payment and settlement/recovery rules, including current inventory checks.

The workspace starter renders the outbound action on the catalog and detail pages. Stable 0.x packages include this behavior, but representative production-host verification remains outstanding. The implementation does not verify the third-party price, availability, sale or fulfillment.

## Enable the private cart and checkout

The following APIs are included in stable `0.1.0`; they were not included in the initial catalog-only prerelease.

The existing default checkout deployment is single-tenant. The workspace implements experimental
seller-scoped marketplace flows, but does not yet provide a production-ready seller-isolated
deployment. Before enabling multiple tenants or sellers, verify
tenant identity and scope across storefront sessions, CMS operations, staff and agent access,
provider webhooks, recovery credentials, and background work. Verify that every database query,
unique key, reservation, order, event, audit entry, and migration uses the same tenant scope.
For marketplace checkout, verify seller attribution, payment allocation, transfers, refunds,
and cross-seller access before enabling those paths.

Order records are system-private: generic CMS collection read, write, search and media paths cannot
expose or mutate them, including for CMS admins. Use owner-scoped checkout status or the explicit
staff/seller operations, which recheck the host grant and seller scope. CMS staff roles alone do
not grant generic order access.

An experimental server-side `marketplace` option can resolve the stable `marketplaceId`, policy,
and seller ownership for quote calculation. The identifier must come from trusted server context;
it is frozen into the private allocation and affects the quote version. Its `lockForCheckout` callback must acquire transaction locks for all policy
and seller data that `resolve` reads; both callbacks must use trusted server state and must not
make provider requests while locks are held. Confirmation rechecks the quote under those locks
and stores the allocation privately. Marketplace attempts are rejected unless the host also
configures the experimental Stripe routing and its recovery scheduler described below.

To manage the policy and seller eligibility in TanCommerce, provide
`marketplace.policyManagement` with the same trusted `marketplaceId`, server-owned initial policy,
and explicit host-grant callbacks. This enables `tancommerceGetMarketplacePolicy`,
`tancommerceSetMarketplacePolicy`, and `tancommerceSetMarketplaceSeller`; the callbacks run in the
storage transaction and must lock/recheck their grant and seller identity there. Seller identity
resolution returns only a SHA-256 digest and locks the host seller mapping whenever a transaction
is supplied. Agent and API-key sessions are rejected. The stored
policy revision, fee bearer, routing mode, seller active status, and optional commission override
are then used by quote and confirmation allocation; an explicit zero override is preserved. The
host's `marketplace.resolve` still supplies trusted line ownership and discount eligibility. A
resolved line may also supply `productCommissionBps`; when present, this server-derived percentage
rate takes precedence over the seller override, including an explicit zero. If absent, the seller
override takes precedence over the store default. The client cannot submit any of these rates.
`lockForCheckout` must protect the host mapping and product commission data it reads. This is the
percentage commission precedence subset of WooCommerce Product Vendors; fixed-amount commissions,
manual commission edits, and commission payout scheduling are not provided by this contract. Keep
`marketplace.policyManagement` off until these callbacks are bound to the host's real authorization,
identity, and product data.

### Shopper shipping address book

Set `nativeShippingAddressBook: true` on a checkout-enabled host with a verified shopper
account resolver to store up to ten shipping addresses per shopper. The optional
`shopperAddresses` adapter continues to own billing addresses. Its existing shipping address
appears as the default until the shopper first updates the new address book, which saves the
initial address together with the update.

Use `tancommerceListMyShippingAddresses` to load the entries,
`tancommerceSaveMyShippingAddress` to add or edit one,
`tancommerceDeleteMyShippingAddress` to remove one, and
`tancommerceSetDefaultShippingAddress` to select or clear the default. Deleting the default
clears the selection. The single-address API reads and updates the current default when the
host enables the native book. The shopper's commerce export includes the saved entries.
Use `tancommerceUseMyShippingAddress` to apply an owned address's country, region, postcode, and city to checkout. The selected address does not change the saved default. The starter account page manages the saved entries. When the host enables checkout destination input, shoppers can select a saved address at checkout and refresh the destination.

For a private audit view, enable `marketplaceAudit` with the same marketplace ID, an optional
`retentionDays` override (365 by default), and an `authorize` callback that grants `read`,
`set_hold`, `release_hold`, and `purge` independently. This registers staff-only audit operations;
the backing event and hold collections have no generic CMS access. The host must schedule
`runMarketplaceAuditRetention({ marketplaceId })` from a trusted server worker. Each run purges at
most 1,000 expired events, and an active legal hold prevents deletion. Seller/account and policy
mutations append scoped audit events when the marketplace workflow is enabled.

For experimental Stripe marketplace routing, provide `stripeMarketplace` alongside
`stripeCheckout` and `marketplace`: set the trusted platform `scope`, a
`resolveSellerSubjects` callback, and `recoveryScheduled: true`. The callback receives the
checkout transaction and must lock the host seller-identity mappings it reads until commit.
Marketplace Stripe Checkout currently accepts card payments only; asynchronous payment methods
remain unavailable until their later-failure and transfer-recovery handling is implemented.
Create seller associations through the authorized onboarding operations and refresh each
seller's capability using `refreshStripeMarketplaceSellerCapability` from a trusted server
worker; the helper reads `STRIPE_SECRET_KEY` from the environment. Capability observations
expire after five minutes. A provider account ID alone does not establish seller ownership.

The host must run `recoverStripeMarketplaceOrders` periodically for each configured scope,
following `nextCursor` to the end and restarting from the beginning on the next cycle. Supply
`resolveSellerSubject`, which must lock the host's seller mapping in the given transaction.
Monitor `ineligible`, `not_started`, and `needs_reconciliation` results and arrange authorized
staff follow-up; this package does not install a scheduler or alerts. `processStripeMarketplaceOrder`
and `processStripeMarketplaceSellerMovement` are also trusted server-worker APIs. Do not expose
them as public HTTP or agent operations. They use the frozen order allocation, record a claim
before sending, and do not automatically repeat an uncertain transfer. Their `observed` result
is a transfer observation, not proof of a payout. Reconciliation also stores the latest observed
Stripe reversal amount and time on the private seller movement; an older observation cannot reduce
that amount. This is a transfer-level observation and does not by itself attribute a recovery to
a particular refund. The scheduler also revisits refunded orders to reconcile existing movements;
it does not start new transfers for fully refunded orders. The host remains responsible for scheduling,
monitoring, and protecting the worker, and marketplace refunds and seller-facing access are not
yet complete.

The server-only `inspectStripeRecipient` helper in `tancommerce/payment-provider` reads an
Accounts v2 recipient's transfer capability and checks the configured platform, mode, country,
and default currency. An active capability does not prove the account belongs to a particular
seller or that a specific cross-border transfer is allowed. Seller-bound onboarding and routing
checks are still required before money can move.

Create the build-time plugin with `createTancommerceDefinition({ cart: true })`. Reuse that definition
when registering `tancommerce({ definition: commerceDefinition, resolveCartOwner })` on the server.
The resolver verifies the host's shopper or guest session and returns a stable identity, or `null`
for an anonymous caller. Include the tenant in that identity if the host serves multiple tenants.
Keep the resolver independent of the CMS staff session.

The CMS exposes `tancommerceGetCart` and `tancommerceSetCartItem` for the verified shopper's cart.
Checkout quote review also checks that writable atomic Postgres storage and its required unique
indexes are ready. If index preparation fails or times out, checkout remains unavailable until
storage is ready; catalog reads remain separate.
See the [cart tests](https://github.com/TanCommerce/tancommerce/blob/main/packages/core/tests/cart.test.ts) for request and privacy examples. The scaffold's default catalog profile uses the catalog-only definition.

The workspace also exposes `tancommerceGetCheckoutQuote` and `tancommerceConfirmCheckout` under the
same configuration. The quote returns a merchandise subtotal, any price changes, the itemized
adjustments, the payable total, and a quote version. Posting an accepted version holds stock for
15 minutes on the CMS Postgres adapter or
its PGlite development mode. See the [checkout operation tests](https://github.com/TanCommerce/tancommerce/blob/main/packages/core/tests/checkout-operation-contract.test.ts) for request, retry, and error examples.

When checkout is enabled, the definition also registers staff-only `coupon`, `shipping_zone`,
`shipping_method`, `tax_rate`, and `store_settings` collections, plus the shopper operations
`tancommerceApplyCoupon` and `tancommerceRemoveCoupon`. Coupon codes are
normalized with Unicode NFKC and uppercase before uniqueness checks. `percent` amounts are
percentage basis points, so `1000` means 10 percent. `fixed_product` discounts are minor units per
cart quantity, and `fixed_cart` discounts are minor units split per cart quantity and capped by
each eligible line's remaining price. Fixed discounts require the cart currency. Coupon amounts
come from the private collection, never from shopper input. Quote versions bind the coupon rules
and resulting discount, and paid Stripe or verified provider orders retain the pricing snapshot.

Coupons can target included or excluded products and categories. Product and category inclusion
rules are each required to match the cart. Percentage and fixed-product discounts apply only to
eligible lines, and a coupon is rejected when every line is excluded. A fixed-cart coupon rejects
the cart when any excluded product or category is present. Product IDs also match their parent
product for variants. Staff can select specific variants through the private
`variantRestrictions.includedVariantIds` and `variantRestrictions.excludedVariantIds` relations.
A variation target matches only that variant, while a parent
product target matches each of its variants. Fixed-cart coupons require an included target in the
cart and reject when any excluded target is present, then allocate the discount across all cart
lines. The server resolves target IDs from the current catalog, and changing the saved coupon rule
invalidates a reviewed quote. These fields use TanStack CMS relation fields and the host's existing
admin forms. TanCommerce stores CMS document IDs, so imports must map WooCommerce's numeric product
and variation IDs explicitly. The checked source is the WooCommerce 11.3.2 [coupon selector](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/admin/meta-boxes/class-wc-meta-box-coupon-data.php#L191-L209), [per-product matcher](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/class-wc-coupon.php#L1021-L1060), [fixed-cart inclusion validator](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/class-wc-discounts.php#L820-L859), and [fixed-cart exclusion validator](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/class-wc-discounts.php#L1046-L1097).

Optional coupon spend limits are inclusive and use the current merchandise subtotal in minor units
before shipping and tax adjustments. Threshold rules require a coupon currency matching the cart.
The CMS field currently defaults an omitted coupon currency to USD, so other-currency stores must
set it explicitly. This does not reproduce WooCommerce stores that compare limits against tax-inclusive
displayed subtotals, or host-specific threshold policies.

Global and per-shopper usage limits count active checkout holds and paid uses. Verified cancellation,
expiry, and definitive payment failure release a held use. A successful refund does not return a
consumed use. Per-shopper limits use the host's stable `ResolveCartOwner` identity. Guest usage is
not aggregated by billing email as WooCommerce can do. Core does not yet provide a general
single-store refund workflow, so coupon use behavior through an end-to-end refund has not been
verified.

Free-shipping coupons are represented by the server-owned `freeShipping` flag and may use a
zero-amount discount. A saved `free` shipping method can require no condition, a minimum amount, a
free-shipping coupon, either, or both. A positive minimum has an explicit currency and can be
evaluated before discounts or after them. For a minimum rule, the host's `resolveAdjustments`
callback must return `freeShippingThreshold` with the displayed pre-discount subtotal, discount tax,
and whether displayed prices include tax. The callback also receives the validated coupon. Core
rechecks the saved method revision and requirement during quote and confirmation, and rejects an
unavailable method or a nonzero charge for a free method. A free-shipping coupon does not select or
override a shipping method; the host must select a configured free method for the coupon to affect
shipping.

The host still resolves destination zones, packages, available methods and applicable tax inputs;
this does not establish full shipping-zone or tax parity. Coupon stacking, sale-item exclusions,
and seller-level marketplace discount allocation remain unsupported. Checkout rejects a coupon
when a host-provided discount is already present and rejects coupons when the host configures
marketplace seller allocation. These outcomes remain explicit until those rules can be reserved
and attributed atomically.

`calculateLineTax` applies ordered, already-selected basis-point rates to one line (for example,
`1000` means 10%). Supply each rate's `compound` flag. It accepts integer currency minor units and
an `inclusive` or `exclusive` price basis, then returns net, per-rate tax, total tax, and gross
amounts. Each rate rounds half up to a minor unit; exclusive calculations apply regular rates before
compound rates using unrounded intermediate values, while inclusive calculations remove compound
rates in reverse order before extracting regular tax. Invalid, unsafe, or overflowing inputs are
rejected. `calculateRegularLineTax` is the non-compound convenience form and `calculateSingleRateTax`
is the one-rate form. They do not resolve destinations or tax classes, select rate priorities,
calculate shipping tax or exemptions, or serve as checkout adjustments. Hosts must continue to derive
checkout tax from trusted server context through `resolveAdjustments`; these helpers do not establish
tax parity.

`matchTaxRates` selects already-loaded trusted rate candidates for a host-selected country, region,
postcode, city, and canonical tax-class slug. It matches the pinned WooCommerce 11.3.2 fixtures for
exact locations, trailing wildcards, numeric and alphanumeric ranges, specificity ordering, and one
rate per priority. It currently normalizes postcodes by uppercasing and removing spaces and hyphens,
with the US/PR/MN ZIP+4 range rule; it does not implement all WooCommerce country-specific postcode
formatting and validation or WordPress filters. `matchShippingTaxRates` filters selected rates by
their shipping flag. The server-only `loadPublishedTaxRateCandidates` reads paginated, published,
non-deleted `tax_rate` documents through TanStack CMS storage and adapts nested postcode/city rows;
invalid published configuration fails closed. These helpers do not choose a taxable address, validate
jurisdictional tax policy, or feed checkout totals. The integer basis-point representation also does
not represent every four-decimal WooCommerce percentage rate.

To enable hosted checkout, pass `stripeCheckout: { successUrl, cancelUrl }` to the server plugin
and set `STRIPE_SECRET_KEY` in the server environment. An optional `resolveAdjustments` callback
calculates shipping, discounts, and tax from trusted server context during quote and confirmation.
It runs after coupon validation and receives that validated coupon when one is applied. To select a
configured free-shipping method with a positive minimum, return the method ID, a zero shipping
amount, and the `freeShippingThreshold` evidence described above; core rechecks the saved rule.
With an active confirmed hold, call `tancommerceStartCheckout` with the checkout ID to get the
Stripe-hosted URL. Reuse that checkout ID to resume the same Session.

Forward Stripe's original webhook request to `handleStripeCheckoutWebhook(request)` in the host's
server route and set `STRIPE_WEBHOOK_SECRET` on the server. Query `tancommerceGetCheckoutStatus`
with the checkout ID to read persisted payment and fulfillment status for the shopper or staff.
The webhook handler accepts at most 1 MiB of request body and returns HTTP 413 for larger
deliveries; it measures the received bytes even when `Content-Length` is absent or incorrect.
Hosts can pass `{ admit }` as the handler's second argument to apply their own rate or abuse
controls. The callback may return `{ allowed: false, retryAfterSeconds }` to respond with HTTP
503 and a `Retry-After` header; an unavailable callback also returns 503 so Stripe can retry.
Derive network identity from trusted host infrastructure, reserve capacity for genuine retries,
and do not consume the request body in the callback. No limiter is installed by default.

To capture dispute history for paid single-store orders, subscribe the same Stripe account
endpoint to `charge.dispute.created`, `charge.dispute.updated`, and `charge.dispute.closed`.
TanCommerce retrieves the current dispute from Stripe and records the status, amount, and evidence
deadline when the payment intent belongs to a captured order in the configured account and mode.
Each Stripe delivery produces at most one private observation. The observation timestamps
describe the webhook event and the local read separately. If Stripe already marks the associated
Checkout Session paid but TanCommerce is still settling the verified checkout, the handler
returns HTTP 503 so Stripe retries the dispute after settlement. Use the Stripe Dashboard for evidence
submission.

Hosts can configure `stripeDisputeAlert.resolveRecipients({ storeId, orderId })` on the
TanCommerce runtime and inject a mail adapter to alert merchant staff at the first observed
dispute, including a dispute Stripe has already resolved. Return an empty array to suppress mail for an order. The CMS
outbox retries delivery, and mail adapters can use the stable per-recipient idempotency key. For
subscription renewals, configure `stripeDisputeAlert.resolveRenewalRecipients` to authorize
recipients for the supplied Stripe account, mode, subscription, and invoice. TanCommerce
requires one paid Stripe invoice payment for the disputed PaymentIntent and verifies that
the renewal belongs to an account-scoped subscription recorded by TanCommerce. Configure
`stripeDisputeAlert.resolveSignupRecipients` for the initial paid subscription invoice. If
the subscription is still being reconciled, TanCommerce can verify the invoice against the
saved signup and the subscription's Stripe customer and price.

For Connect orders charged on the platform, configure
`stripeDisputeAlert.resolveMarketplaceRecipients` with staff grants for the supplied
marketplace and Stripe account. TanCommerce verifies the platform PaymentIntent and
transfer group against the saved order allocation before recording the dispute. A confirmed
loss reduces the marketplace order's net collected balance and the amount available for new
marketplace refunds. A later win restores the balance. Staff review and initiate any
seller-transfer reversal separately in Stripe.

For captured single-store Stripe orders, the staff order view shows the lost-dispute amount
counted against the payment and the net collected amount after refunds. A loss reduces the
amount available for a new Stripe refund. A later win removes that dispute from the balance,
and a redelivered loss cannot reapply it. Confirmed refund history continues to describe actual
refunds, so dispute observations do not trigger refund emails, inventory restocks, or tax
refund entries. The order status report groups paid orders by their placement date and currency. Its
net total includes confirmed refunds and the current balance of lost disputes on those orders.
A later win updates the original order's report cohort. A confirmed loss that exhausts the collected
balance blocks new carrier bookings and staff or bulk fulfillment of the order. Staff can
refresh tracking for existing shipments and void previous fulfillment records. A later win
restores eligibility when the order meets the usual fulfillment requirements.

The owner can call `tancommerceCancelCheckout` to explicitly cancel an unpaid Session. CMS admins
can list and retry recorded payments and fulfillment exceptions. Use `authorizeCheckoutRecovery`
to grant that access to other staff. This legacy recovery queue is store-wide. If marketplace
checkout is configured or marketplace checkout history exists, `authorizeGlobalMarketplaceRecovery`
must explicitly grant the caller access to every marketplace and seller in the store, including for
CMS administrators. Do not grant it for seller- or tenant-limited staff; scoped marketplace recovery
is available separately with `marketplaceRecovery`. Configure `listAuthorizedTargets` with a
scope-bound cursor and `authorize` to lock and verify the staff grant and marketplace mapping in
the supplied transaction. `tancommerceListMarketplaceRecovery` returns only reauthorized targets;
`tancommerceRetryMarketplaceRecovery` rechecks the grant before state changes. These operations
can affect or expose the whole order, so they require permission across every seller in that order;
do not grant them on a single seller's authority. Agent, API-key and requestless calls are rejected.

`marketplaceSellerView.authorize` enables `tancommerceGetSellerOrder` for a known order. The host
must authenticate the seller and lock its seller-to-marketplace identity and grant in the supplied
transaction; the submitted seller ID is not proof of identity. The response contains only that
seller's lines and original allocation. It does not include customer details, other sellers,
provider destinations, refund recovery, or proof that a payout occurred. For discovery, configure
`listAuthorizedOrders` to return only that seller's order IDs and a cursor bound to their verified
seller and marketplace identity. Each result is reauthorized before it is returned. Stripe orders
also show the seller's recorded transfer state and, when independently observed, the reversed
amount. Flutterwave orders can include the recorded fulfillment-transfer observation. Paystack
orders show the seller's original authenticated split observation. These provider observations do
not prove bank settlement, current funds, or refund-specific seller recovery. The starter seller
page currently shows allocations and line items; it does not display provider movement details.
An authenticated Stripe delivery whose checkout attempt is unavailable is recorded as
`awaiting_attempt` and receives a retryable response. Staff can inspect and retry the event;
the handler does not treat the browser return or the event alone as payment evidence.

The experimental `handleProviderPaymentWebhook` and `recoverProviderPaymentEvents` server APIs
provide scoped event intake and recovery for the workspace Paystack and Flutterwave adapters.
Configure
the registry, account and environment, signature header and secret, accepted event types, and
independent payment verifier entirely on the server. Forward the original request unchanged; the
optional admission callback must not consume its body. The handler limits bodies to 1 MiB and
returns 200 only after verified settlement; unresolved work receives 503. Run recovery periodically
for every configured scope, following `nextCursor` to the end. Monitor `error` and `needs_review`
results and investigate them; the API does not install a scheduler or an alerting system.
These APIs do not enable Paystack or marketplace checkout by themselves: account ownership,
provider routing, and end-to-end provider evidence are still required.

Hosts may configure `providerCheckout` with one scoped registry entry and optional `alternatives`,
each with server-selected provider/account requirements, trusted return URLs, and an independent
payment verifier bound to that provider account. This exposes an owner-scoped provider list and
start and reconcile operations for ordinary checkouts, Paystack payment-time splits, and explicitly
configured Flutterwave fulfillment-time transfers. The list returns provider IDs, labels and supported checkout requirements,
but never account IDs. The shopper may submit only a listed provider ID; account scope, amount,
requirements, URLs and verifier remain server-selected. Reconciliation resolves the verifier from
the persisted provider attempt rather than a client-supplied provider ID. The core accepts a
marketplace allocation only when it is frozen in the checkout, seller destinations are bound from
trusted host evidence, and the selected provider advertises the required routing and fee policy.
The generic marketplace path supports Paystack payment-time routing with platform-funded fees,
Stripe's separate-charge workflow, and an explicitly configured Flutterwave fulfillment-time payout
for exactly two sellers. Flutterwave never advertises or performs checkout splits: the host must
verify seller fulfillment, same-account sender and seller-owned recipient eligibility, and funding
before opting into its transfer adapter. Unknown transfers require read-only reconciliation, and
refunds after payout retain manual seller-recovery review.
The start operation records an intent before calling the provider;
an uncertain result remains unknown and is not automatically reissued. Reconciliation checks
the stored checkout and verified amount, currency, reference and payment identity before applying
order and inventory effects. Protect the verification endpoint with host rate limits and configure
signed webhook intake and scheduled recovery separately; a browser return is not payment proof.
The host must verify the provider's account and capability configuration. Neither operation
changes the default registered providers, which advertise no Paystack or Flutterwave payment
capabilities until the host explicitly constructs and registers a scoped provider instance.

For staff diagnostics, a host may pass `providerConnectionChecks` with server-held probes such as
the `checkConnection` method returned by the Paystack or Flutterwave hosted-provider factory. The
`tancommerceCheckPaymentProviderConnection` read-only operation rejects shopper, agent and API-key
contexts, then requires the host's provider-specific `authorize` callback. It returns only the
configured provider ID, display label and authenticated status; provider errors are normalized and
credential values, tokens, account references and raw upstream messages are not returned. Hosts
should lock or recheck their staff grant according to their authorization model and rate-limit the
operation before exposing it in a diagnostics UI.

### Provider payment states and webhook retries

| Provider        | Successful payment                                                                                                                                                                                                       | Pending or customer action                                                                                                                                                             | Unpaid/retryable                                                                                                                                                                  | Webhook acknowledgement                                                                                                                                                                                                                                                                                                     |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Stripe Checkout | A verified paid Session, or verified successful PaymentIntent with the frozen amount received. `checkout.session.completed` alone can still describe an asynchronous unpaid Session.                                     | `processing`, `requires_action`, `requires_confirmation` and unpaid completed Sessions remain pending; wait for the matching asynchronous event or provider readback.                  | A verified canceled/failed result is unpaid; do not release a hold from a browser return or an ambiguous event.                                                                   | Stripe retries live deliveries for up to three days with exponential backoff and sandbox deliveries three times over a few hours. This runtime returns 503 for unresolved events so Stripe can retry; see [Stripe webhook delivery](https://docs.stripe.com/webhooks#automatic-retries).                                    |
| Paystack        | Server verification must report `success` and match reference, account/environment, amount and currency.                                                                                                                 | `ongoing`, `pending`, `processing` and `queued` remain pending.                                                                                                                        | `failed`, `abandoned` and `timeout` do not fulfill; only the core's verified cancellation/terminal rules permit a new attempt. `reversed` needs refund/chargeback reconciliation. | Paystack requires `200`; live retries run every three minutes for four tries then hourly for up to 72 hours, while test retries are hourly for 10 hours (30-second attempt timeout). Persist before acknowledging; see [Paystack webhooks](https://paystack.com/docs/payments/webhooks/).                                   |
| Flutterwave v4  | Only independently retrieved `succeeded` charge evidence that matches the scoped account, attempt, reference, amount and currency can settle. The direct-order response `success` means order creation, not paid status. | Charge `pending` and direct-order PIN/OTP/requery/additional-fields/payment-instruction/bank-transfer/QR actions remain pending or unresolved; only redirect is currently implemented. | Charge `failed`/`voided` do not fulfill, but terminal reservation release is not account-verified.                                                                                | Durable intake must precede acknowledgement. The [v4 webhook guide](https://developer.flutterwave.com/v4/docs/webhooks) documents HTTP 200 within 60 seconds and three 30-minute retries when dashboard retries are enabled. These documented settings do not prove delivery or recovery for a configured merchant account. |

These mappings are deliberately conservative. Unknown, conflicting or stale observations stay
reviewable; they must not authorize another charge or payment effect. Paystack references
[verification states](https://paystack.com/docs/payments/verify-payments/); Flutterwave references
[v4 charge states](https://developer.flutterwave.com/v4/api/charges/charges_get) and its
[v4 direct-order actions](https://developer.flutterwave.com/v4/api/orchestration/orchestration_direct_order_post).

Hosts that configure `marketplaceFulfillment` also expose staff-only seller fulfillment recording
and revocation operations. Its `authorize` callback must grant the specific action, order, and
seller; even CMS administrators need an explicit grant. Its `resolveEvidence` callback obtains the
seller's complete fulfillment units and evidence revision from trusted server data. Both callbacks
run in the checkout storage transaction and must lock the permission and evidence rows they read
until that transaction commits. Follow a consistent lock order across the host's writers. Client
inputs cannot supply fulfillment units or the acting user. API-key and agent sessions are denied,
and these operations are not exposed as agent tools. The operations record local state only; they
do not enable marketplace checkout or dispatch a provider transfer.

Hosts may configure `marketplaceOnboarding` to expose staff-only begin and complete operations
for seller account association. `authorizeAndResolve` must explicitly grant the action and
return the seller subject and provider account scope from trusted server data; it must lock its
grant and identity rows until the supplied transaction commits and must not call a provider while
holding those locks. Completion checks the grant and binding again after verification. The `verify`
callback runs outside the transaction and must authenticate provider evidence binding the
challenge, seller, account, environment and currency. A staff assertion, browser return or
submitted provider account ID is not proof. The challenge is a single-use secret and must be
protected from logs and other users. Administrators require a grant; agent and API-key sessions
are denied. A successful association remains unchecked for eligibility and does not enable
marketplace checkout or money movement.

To invite a seller, configure `marketplaceOnboarding.invitation` with an HTTPS
`sellerPortalUrl` on the host's authenticated seller site and a `resolveRecipient` callback.
The host verifies the current recipient email and returns it with the same seller subject used
by its onboarding grant. Authorized staff call `tancommerceInviteSellerOnboarding` with a
seller ID, provider ID, currency, and request UUID. Reuse the UUID when retrying the same
invitation so a mail adapter that supports idempotency can deduplicate delivery. The email
opens the host seller portal. The host checks the signed-in seller before starting provider
onboarding and generates provider links there. Adapter acceptance does not establish inbox
delivery.

For Stripe Accounts v2, a trusted server may use `createStripeRecipientForOnboardingOnce` from
`tancommerce/payment-provider` after it has authorized the seller and persisted an account-creation
intent. Supply the host-verified seller `contactEmail` for Stripe’s required account contact field.
It creates a recipient-only account, requests `stripe_transfers`, records a digest binding
the Stripe platform, environment, marketplace, seller subject, active challenge, country, currency
and request ID in provider metadata, and reads the account back before returning its ID. Pass dashboard access and
fee/loss responsibilities explicitly; Stripe documents constraints for Express and Full dashboards
in its [Accounts v2 configuration guide](https://docs.stripe.com/connect/accounts-v2/connected-account-configuration).
Persist the returned ID in private host storage before creating a link. An `unknown` result must
keep the same request ID and block a replacement account; retry only until the persisted request
deadline, then reconcile manually.

Persist a unique `linkRequestId` before calling `createStripeOnboardingLinkOnce` and reuse it only to
reconcile that same request; a separately authorized refresh gets a new ID. Configure HTTPS return
and refresh URLs from host-owned origins and include the challenge state exactly once in each URL.
Treat the returned URL as a short-lived secret: do not log it or expose it to another seller.
Authenticate the seller again on both return and refresh, then use
`verifyStripeRecipientOnboardingEvidence` inside the configured
`marketplaceOnboarding.verify` callback, passing that callback's `token`, to retrieve provider state
and verify the persisted seller and challenge binding. A redirect or completed form is not itself
proof of eligibility. The host still authorizes
staff, stores request/account state, binds the current single-use challenge, refreshes capability
eligibility before routing, and exposes no unauthenticated account-creation or link endpoint.

Hosts may configure `marketplaceRefund` to expose a staff-only operation that reserves selected
order units and refund components. Its `authorize` callback must explicitly grant the authenticated
staff member the requested `preview`, `reserve`, `read`, `restock`, or `notify` action for the order and the entire
selection, including any seller scope; CMS
administrators are not automatically granted access. The callback runs in the checkout storage
transaction and must lock the permission and scope rows it reads until commit, using a consistent
lock order with the host's other writers. API-key and agent sessions are denied. The returned
reservation records a local allocation only: it does not submit or confirm a provider refund,
restore inventory, or notify the customer.

Call `tancommercePreviewMarketplaceRefund` first with the order and selected components. It
returns the shopper amount, potential seller recovery allocations, whether manual review and
acknowledgement are required, and a review token. These allocations are potential exposure;
they do not assert that money was transferred or recovered. Submit the token with the same
selection to `tancommerceReserveMarketplaceRefund` after review. The reservation is rejected
if the order or refund ledger changed; request a fresh preview. A retry with the same request ID
and original details returns the existing reservation.

The same grant protects `tancommerceGetMarketplaceRefund`, which reads the reservation, its
provider observation, seller recovery allocation, and any completed restock. Staff with an
explicit `restock` grant can call `tancommerceRestockMarketplaceRefund` after a provider confirms
the refund; a zero-value return does not require a provider request. It restores only selected
units whose original checkout actually decremented tracked inventory. The stock updates and the
restock checkpoint commit atomically, so retries do not add stock twice. The operation rejects an
unconsumed original stock allocation, unavailable or no-longer-tracked inventory, and unconfirmed
refunds. It does not send a customer notice. To request a customer notice, staff with a separate `notify`
grant call `tancommerceRequestMarketplaceRefundNotice`. The request can be recorded while the
refund is pending. Configure a trusted scheduler to call `recoverMarketplaceRefundNotices` for
each Stripe or Paystack account and scope, following its cursor and restarting at the first page.
The worker waits for a confirmed customer refund and uses a durable lease and retry checkpoint.
The host must authorize the order in the supplied transaction, select the recipient from trusted
server data, and use a delivery channel that deduplicates the provided stable idempotency key,
including after timeouts or a lost response. Without such a channel, at-most-once delivery cannot
be guaranteed. No channel is configured by default; pending notices remain in the private ledger
and are visible through the authorized refund status. For an authorized Stripe marketplace
reservation, a trusted host worker can call `processStripeMarketplaceRefund` with its order,
request ID, and server-configured scope. The worker records its dispatch before requesting the
refund and reconciles uncertain results instead of sending another request. Schedule
`recoverStripeMarketplaceRefunds` for each scope, follow its `nextCursor` until null, and restart
from the beginning on the next cycle. Monitor errors and `ineligible` or `needs_reconciliation`
results. Confirmed Stripe refund observations update the order's refunded amount and payment
status atomically. The worker does not install a scheduler, restore stock, send notices, or recover
seller transfers. A provider `succeeded` observation is a customer refund
status and does not mean the seller allocation has been recovered.
When Stripe reports any amount refunded on a source charge, this experimental transfer worker
does not submit further seller transfers against that charge; those movements need staff
reconciliation until partial-refund transfer handling is implemented.

A verified payment that cannot allocate stock creates a private payment exception in the same
transaction as the order. Configure `paymentException.authorize` to grant scoped staff access to
`tancommerceGetPaymentException`, `tancommerceListPaymentExceptions`, and
`tancommerceAcknowledgePaymentException`; the host must lock the
staff grant and order scope during the callback. List pages may contain no visible items while
still returning a cursor; follow it until null. For discovery, the host must additionally configure
`listAuthorizedOrders` to return only discoverable orders and a cursor bound to that staff scope;
each returned order is reauthorized before its exception is shown. A successful fulfillment retry marks the exception
resolved. The host must periodically run `recoverPaymentExceptionNotifications`, following its
cursor and restarting from the first page each cycle. Supply an order-scoped authorization callback
and a notification channel that durably honors the supplied idempotency key, including after a
timeout. The worker records failed deliveries and retries with bounded backoff; it defaults to a
15-minute initial alert and daily escalation after 24 hours until resolved or acknowledged.
Acknowledgement records the authorized staff actor and stops new notification claims; a delivery
already claimed may still complete. Missing notification
configuration remains visible as `not_configured`. These alerts cover paid stock exceptions;
other payment, refund, dispute and seller-recovery incident types still require implementation.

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
lookup key, and an injected mail adapter. The [starter setup](../packages/starter/README.md#enable-checkout)
shows how these pieces fit together.

For Paystack marketplace disputes, configure an account-bound `disputeReader` on both
`handleProviderPaymentWebhook` and `recoverProviderPaymentEvents`. Signed dispute events remain
retryable when no reader is configured. The reader must independently verify its credentials and
compare the dispute to the original transaction; `createPaystackDisputeClient` supplies this
readback when given a host-verified account binding. The worker stores a private observation for
each provider update, with original seller allocations as potential exposure. Neither the disputed
amount nor seller recovery is inferred. With `marketplaceRecovery` enabled, staff granted
whole-order fulfillment recovery read access can call `tancommerceGetMarketplaceDispute` or
`tancommerceListMarketplaceDisputes`. Staff dispute alerts and provider sandbox verification
remain outstanding.
