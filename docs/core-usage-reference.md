# TanCommerce core usage reference

This document preserves the detailed installation, API, and capability notes for `tancommerce`. For the short npm quick start, see the [package README](../packages/core/README.md).

TanCommerce adds commerce APIs and Stripe-first checkout to [TanStack CMS](https://github.com/TanStack/cms). It provides products, variants, catalog queries, carts, inventory reservations, orders, and server-side payment operations. The CMS host remains responsible for shopper and staff identity, routes, storage, and deployment.

TanCommerce is a pre-1.0 commerce package for TanStack CMS. The core package is `tancommerce`; optional integrations are separate `@tancommerce/*` packages. Use the npm `latest` tag for the stable 0.x release. This package does not use the WordPress runtime or theme system.

## Start a catalog storefront

Create a local TanStack Start storefront with the published creator:

```bash
pnpm dlx @tancommerce/create@latest my-store
cd my-store
node scripts/prepare-cms.mjs
pnpm install
pnpm run dev
```

The default template is a catalog demo. It uses local PGlite storage and demo staff authentication. The published creator template pins its own TanCommerce and TanStack CMS versions. Check the generated `package.json`, workspace file, and README when you need to know those exact versions. The generated setup is for local evaluation and needs host-specific authentication, storage, routes, and deployment work before production use.

The creator also accepts `--checkout` for a single-merchant, platform-owned Stripe example:

```bash
pnpm dlx @tancommerce/create@latest my-store --checkout
```

Follow the generated README and `.env.example`. Keep Stripe credentials and webhook secrets on the server. This starter is a local 0.x integration example. It does not configure a marketplace, seller payouts, or a production Stripe account.

## Add TanCommerce to an existing CMS app

Use Node.js 22.18 or newer and a compatible TanStack CMS installation. TanCommerce declares `@tanstack/cms-core@0.1.0` as a peer dependency. That CMS package is not published to npm, so a registry-only install into an empty project cannot resolve the peer. The commands below pack the published TanCommerce 0.x package from npm, then use its preparation script to build the matching CMS peer from source for an existing host:

```bash
build_dir=$(mktemp -d)
(cd "$build_dir" && npm pack tancommerce@latest)
tar -xzf "$build_dir"/tancommerce-*.tgz -C "$build_dir"
node "$build_dir/package/scripts/prepare-cms.mjs"
pnpm add @tanstack/cms-core@file:.tanstack-cms/core "$build_dir"/tancommerce-*.tgz
```

Keep the downloaded tarball available for future installs because the dependency points to that file. Installing the same archive used for preparation keeps the core package and CMS revision aligned. The preparation script builds the TanStack CMS source revision used for this TanCommerce release into `.tanstack-cms`. Install other required CMS packages from their corresponding directories there, and configure pnpm overrides so the app uses the same CMS runtime.

For an npm host, run these commands in the same shell after the preparation commands above. Pack the prepared CMS core and install both local tarballs with the provider adapters:

```bash
cms_peer_tarball=$(npm pack --silent --pack-destination "$build_dir" ./.tanstack-cms/core)
npm install "$build_dir"/tancommerce-*.tgz "$build_dir/$cms_peer_tarball" @tancommerce/paystack@latest @tancommerce/flutterwave@latest
```

This npm path still needs the source-prepared CMS peer. A registry-only install into an empty project remains unavailable while `@tanstack/cms-core@0.1.0` is unpublished. Remove either adapter from the command when the host only needs one.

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

### Shopper order history

With carts and checkout enabled, the host can call `tancommerceListMyOrders` and
`tancommerceGetMyOrder` to list and inspect orders for the current `resolveCartOwner` identity.
Both operations require a shopper request and derive the private cart key on the server. Listing
and detail reads join the private checkout attempt and order in one storage transaction. A foreign
or missing order returns the same not-found outcome. Responses include order status, payment and
fulfillment state, totals, and confirmed line snapshots, while omitting customer email and payment
provider identifiers. The host must resolve a stable identity across checkout and later order
reads. Login, cross-device identity, and account profiles remain host-owned. Download grant operations are described below. Staff access uses the separate
`orderAdministration` authorization contract.

### Saved account addresses

For a cart-enabled definition, pass both `resolveShopperKind` and `shopperAddresses` to `tancommerce()`
to expose `tancommerceGetMyAddresses` and `tancommerceSaveMyAddress`. Core requires an account
shopper request, derives the owner from `resolveCartOwner`, rejects guest, agent and API-key access,
and rejects any submitted owner field. The optional host adapter receives the trusted opaque owner
and request, and owns address persistence and tenant isolation. Reads are checked against the strict
public address shape before being returned. The address has first/last name, company, street lines,
city, region, postal code, country code and phone fields. It does not carry account email, login data
or host-specific fields. Passing `null` to the save operation clears one address. Without an adapter,
the read operation explicitly reports `configured: false` and writes return `NOT_CONFIGURED`.

TanCommerce does not create customer profile collections or authenticate shoppers. The host must
keep the same owner binding for each account, store addresses with that account, and apply its
retention and privacy policy. The reference starter page is `/account/addresses`; its default
configuration reports address storage as unavailable until a host supplies the adapter.

### Digital download entitlements

WooCommerce's [downloadable product settings](https://woocommerce.com/document/managing-products/virtual-downloadable/)
cover files, per-product access limits, and expiry. Its [download guide](https://woocommerce.com/document/digital-downloadable-product-handling/)
also documents protected delivery and storage choices. TanCommerce stores host-owned opaque asset
IDs in staff-only product fields. Simple and digital products use the product's **Download Files**,
**Download Limit**, and **Download Expiry (days)** settings. Variable products use those fields on
each variant. Zero means unlimited requests or no expiry.
Each product accepts up to 20 unique files, and a checkout can grant up to 100 files total.

Checkout confirmation copies those settings into private order data. Core creates one deterministic
grant per purchased file only when Stripe capture, a registered provider's server verification, or
a zero-total order is committed. Marketplace checkout fails closed for products with downloads
until seller-owned private delivery is configured. Pending, failed, cancelled, refunded, and
partially refunded orders cannot authorize a download. Partial-refund access remains unsupported
because order-level refund records do not identify refunded quantities per line.

With checkout enabled, `tancommerceListMyDownloads` returns file names, grant IDs, expiry, and
remaining-limit state for an order owned by the current `resolveCartOwner` identity. It omits asset
IDs and storage paths. A host server route can call `authorizeOwnedDownload(storeId, owner, grantId)`
after resolving that same identity from trusted session data. The operation atomically checks order
ownership, verified payment state, grant state, expiry, and the request limit before returning the
opaque asset ID to server code. One request is counted when authorization succeeds, so a storage
failure after authorization also consumes the request.

The host must resolve the asset through private storage and stream it from a host-controlled route.
Do not expose public CMS media URLs or return the asset ID to the browser. `authorizeOwnedDownload`
checks access and consumes one use before returning the asset ID. If storage lookup can fail, a host
can call `prepareOwnedDownloadDelivery`, read from private storage, then call
`consumeOwnedDownloadDelivery` with the returned `expectedDownloadCount`. The second operation
rechecks ownership, payment and grant state, expiry, and the expected count in a storage transaction.
Concurrent reads prepared from the same count cannot both consume a limited grant. The host remains
responsible for authenticating the shopper, configuring private storage, and returning a private,
no-store response. Core does not provide an object-storage adapter or file-transfer route. The
reference starter binds a CMS editor input to the product and variant download fields, so authorized
staff can upload a private file and add its opaque ID and customer-facing name to the CMS draft. It
uses the host's `MediaAdapter` directly and does not create public CMS media metadata. Uploads are
limited by the CMS media upload limit, and adapters that return a public URL for the generated key
are rejected. Removing a file from the product draft detaches it from future purchases and leaves
the stored bytes in place for existing grants. The route does not support range requests or
resumable transfers and buffers the complete file in memory. Hosts with large files need a streaming
storage adapter and route. Local tests verify grants from zero-total, Stripe
test-fixture, and registered-provider test-fixture settlements, plus ownership, expiry, count-limit,
and refund denial. A representative production host, provider account, and released artifact have
not been verified, so this behavior does not establish full WooCommerce download parity.

### Staff order administration

When the host configures `orderAdministration`, TanCommerce exposes authorized order listing,
detail, and the `tancommerceMarkAdminOrderFulfilled` action. Listing and detail require CMS
`content.read`. Completion also requires `content.publish` and the host's per-order grant inside
the storage transaction. It accepts only a paid or no-payment-required single-store order whose
checkout attempt confirms the same payment state and whose stock fulfillment state is ready.
Unpaid, refunded, unresolved, and marketplace orders are rejected. Repeating completion reports
`already_fulfilled` without changing payment, inventory, or seller transfer records. Marketplace
orders remain on their existing seller fulfillment workflow. Hosts with multiple tenants must
scope the supplied authorization callback to the current staff member and order.

When the host opts into `orderRefunds`, TanCommerce exposes
`tancommerceRecordManualOrderRefund`. This action is only for a bank-transfer, cheque, or
cash-on-delivery refund that the merchant has already completed outside TanCommerce. It requires
an authenticated staff member with `content.read` and `content.publish`, a host authorization
grant for that order, a prior private offline receipt matching the order snapshot, a positive
amount in minor units, and an external receipt/reference. The currency is derived from the stored
order. TanCommerce records the merchant's attestation and updates the order refund total in the
same storage transaction. Reusing the same UUID with the same details returns the prior record,
while changed details, a repeated external reference, an unpaid order, an excessive amount, or a
marketplace order is rejected.

`recorded` means a staff member recorded an external action. It is not provider readback or proof
that funds moved. This operation does not call Stripe or handle Stripe Dashboard refunds. Use the
existing marketplace refund workflow for marketplace orders.

The same opt-in configuration also exposes `tancommerceRequestStripeOrderRefund` for paid
single-store Stripe orders. It requires the same staff permissions and a transaction-scoped host
grant. TanCommerce derives the amount and currency from the saved order and verifies the original
Checkout Session, PaymentIntent, account, mode, and captured charge before asking Stripe for a
refund. Orders with marketplace state, Connect transfers, offline payment evidence, a changed
payment identity, or an unverified Stripe response are rejected or left reserved for reconciliation.

Each request has a UUID and immutable server digest. TanCommerce saves a pending claim before the
Stripe request, uses a stable provider idempotency key, and checks Stripe's refund list when a
previous request has an unknown result. It does not submit the same claimed request again during
reconciliation. Pending and unknown provider outcomes reserve the amount against later refunds;
only a verified successful refund increases `refundedAmount`. A verified provider failure or
cancellation releases the reservation. This is an operation-specific Stripe checkout flow; it does
not enable the generic payment-provider refund capability. For either single-store refund
operation, staff may include a `components` selection with variant IDs, a shipping flag, and fee
IDs. Product selections may specify a positive integer quantity; omitted quantity means all
remaining units. TanCommerce derives the selected gross and tax-rate rows from the saved checkout
quote, then requires the requested amount to match that derived total. Shipping and fee selection
refund the entire remaining component. The final quantity request closes minor-unit rounding residue
only when prior item allocations match their quantity-derived amounts. Zero-rate tax rows remain in
the ledger. A saved provider-pending allocation stays reserved and is reused on retry. The source
arithmetic is compared with the executable WooCommerce 11.3.2 `DataUtils` methods using
`scripts/reference/woocommerce-11.3.2-refund-quantity.sh`; fractional quantity and arbitrary
within-line amount allocations remain unsupported.

Orders with an existing amount-only refund cannot switch to component allocations, and an order
with an itemized refund must keep using itemized allocations. Orders without a complete, internally
consistent saved component breakdown can use amount-level refunds if they have no itemized history;
an inconsistent snapshot after an itemized refund fails closed. Staff may request inventory
restoration only with selected item components. TanCommerce restores only quantities whose checkout
attempt records an inventory reduction, and records completion with the refund request so retries do
not add stock twice. A stock or order consistency failure leaves the refund recorded and the restock
marked failed; staff can retry the same request after resolving the inventory issue. Items that were
not reduced at checkout are left unchanged. Custom partial amounts per line, fee, or shipping
component, asynchronous refund reconciliation, disputes, and marketplace refunds remain outside
this slice. Mocked Stripe HTTP tests are local provider-boundary evidence, not a test against a
merchant Stripe account; host and released-artifact acceptance remain separate.

The same opt-in configuration exposes `tancommerceListAdminOrderNotes` and
`tancommerceAddAdminOrderNote`. Notes are append-only, capped at 5,000 characters, and paged with
a stable keyset cursor. Listing requires `content.read`; adding requires `content.publish`, a
server-derived author identity, a UUID request ID, and the host's per-order grant in the storage
transaction. TanCommerce stores notes in an unpublished system collection whose generic collection
and field reads are denied. They are internal staff notes and are never returned by shopper order
operations. The opt-in configuration also exposes
`tancommerceListAdminCustomerOrderNotes`, `tancommerceAddAdminCustomerOrderNote`, and
`tancommerceListMyOrderNotes`. Customer-visible notes use a separate unpublished system
collection. Staff creation requires `content.publish`, a host-authorized order grant, a valid
stored order email, and a configured mail adapter. The note and CMS outbox event are committed
together, and a repeated UUID request returns the existing queued note when its text is unchanged.
The adapter receives a stable `idempotencyKey` so providers that support it can suppress duplicate
sends. CMS event dispatch retries a failed event up to 10 attempts before dead-lettering it. A
successful operation response means the note and notification event were queued. It does not
confirm provider acceptance or inbox delivery. If a provider accepts a message before a worker
crashes, an adapter that ignores the idempotency key may send a duplicate on retry. Hosts using
manual CMS event dispatch must arrange for their dispatcher to run and monitor dead-letter events.
Shopper reads recheck the current owner grant and return only customer-visible note text and time.
Internal notes, author IDs, and recipient addresses remain private. This uses the CMS
[actor model](https://github.com/TanStack/cms/blob/41e86d5baadbfb75f15354a5ce45a790b9bb54e6/docs/architecture/actors.md),
[authentication rules](https://github.com/TanStack/cms/blob/41e86d5baadbfb75f15354a5ce45a790b9bb54e6/docs/architecture/authentication.md),
[storage transactions](https://github.com/TanStack/cms/blob/41e86d5baadbfb75f15354a5ce45a790b9bb54e6/docs/architecture/storage.md),
and [operation registry](https://github.com/TanStack/cms/blob/41e86d5baadbfb75f15354a5ce45a790b9bb54e6/docs/mcp/operations-registry.md).
The WooCommerce comparison source is its [order notes guidance](https://woocommerce.com/document/managing-orders/order-notes/).

Product and tax-rate class fields store canonical class slugs, and variants inherit their product's tax profile. Staff can use the `tancommerce/admin` input through TanStack CMS's renderer extension point. The host must load published `tax_class` slugs through its authenticated CMS API and pass the renderer module to `createRoutes`. The picker uses `--cms-admin-*` tokens, pages through published classes, shows query failures, and preserves a saved slug that is no longer selectable. Checkout rejects unknown and draft class slugs. `loadTaxClassRegistry` distinguishes active classes from soft-deleted classes that saved products still reference. The starter tax resolver and `calculateCheckoutTax` can treat those removed classes as having no class-specific rates when custom resolvers pass both sets. TanStack CMS keeps deleted classes and rates recoverable, so restoring a class reactivates those rates. Permanent deletion removes this history, and a saved reference then becomes unknown. This retention behavior differs from WooCommerce's destructive class removal. The starter's [renderer implementation](../packages/starter/src/cms.renderers.tsx) and [route configuration](../packages/starter/vite.config.ts) show the host integration using the CMS revision pinned by this package. See the [collections and fields guide](https://github.com/TanStack/cms/blob/main/docs/schema/collections-and-fields.md) and WooCommerce [product tax class guidance](https://woocommerce.com/document/managing-products/product-editor-settings/).

## Read the catalog

Call catalog APIs from server code, such as a route loader. Queries include published products and their published, active variants:

```ts
import {
  readCatalog,
  readCatalogProduct,
  readCatalogProductLinks,
  readCatalogRelatedProducts,
} from "tancommerce/catalog";

const products = await readCatalog();
const matching = await readCatalog({ search: "mug" });
const product = await readCatalogProduct("product-id");
const { upsells, crossSells } = await readCatalogProductLinks("product-id");
const related = await readCatalogRelatedProducts("product-id", 4);
```

Staff can select upsells and cross-sells in the CMS product editor. The links
API returns published, catalog-visible products in the selected order and
honors the store's out-of-stock visibility setting. It returns empty lists for
an unpublished or missing source. Hosts can render upsells on product pages
and exclude products already in the cart when presenting cross-sells.
`readCatalogRelatedProducts` returns catalog-visible products sharing a category
or tag, excluding the source and its upsells. Its limit must be between 1 and 100.

`readCatalogProduct` returns one published product or `null`, including published grouped children and their variants. It uses CMS public reads and limits variant queries to those products. When configured, optional product-level `mpn` strings are included in `CatalogProduct` and grouped child output, while variant-level `mpn` strings appear on each `CatalogVariant`. Parent MPN values are not inherited by variants. Hosts can use these values in their catalog and structured-data handling. TanCommerce does not generate storefront JSON-LD for every host. The API also returns the aggregate rating summary when the product has published, approved reviews. Catalog browsing, search, and filtering still load and process the visible catalog in memory. Choose where and how often to query based on the size of your store.

When inventory tracking is disabled, a variant's stock status may be `in_stock`, `out_of_stock`, or `on_backorder`. The catalog keeps an untracked `on_backorder` variant purchasable and returns the optional `onBackorder: true` signal. The starter displays “On backorder” on the product detail page. This manual status does not enable backorders for tracked inventory, and untracked variants do not decrement stock during checkout.

`browseCatalog` uses the store catalog page size when `pageSize` is omitted. The default is 12. Staff can change it to a whole number from 1 to 100 in the starter Store catalog screen. An explicit `pageSize` takes precedence. `loadStoreCatalogPageSize()` reads the same public pagination preference for hosts that need it before rendering. The underlying setting remains private and changes require a current revision and CMS staff permission.

`browseCatalog` applies search and published category/tag filters before sorting and pagination. When `order` is omitted, it uses `menu-order`, matching WooCommerce's default catalog sort. Staff set **Catalog order** in the native CMS product editor. Lower safe-integer values appear first, missing legacy values default to zero, and equal values sort by case-folded product title with the CMS document ID as a deterministic final tie-breaker. The staff-only field is read through the CMS system context only for product IDs already returned by the public catalog query, and it is never included in the public `CatalogProduct` shape. WooCommerce 11.3.2 also orders by `menu_order` and then title. TanCommerce's case-folded title comparison and deterministic document-ID tie-break can differ from WordPress database collation and unspecified same-title ties.

Both `readCatalog` and `browseCatalog` accept `categoryIds` and `tagIds` arrays. A product matches any selected category and any selected tag when both groups are provided. Selected categories include their published descendants. Singular and plural values are combined within each group. Empty arrays add no filter. An unknown or unpublished selected ID returns no results for that query. Each call keeps its own selections. See the [multiple-selection evidence](./woocommerce-parity/m02-catalog-multiselect.md).

Explicit title ordering, price low-to-high or high-to-low, and average-rating ordering are also supported. Price ordering uses the minimum or maximum active published variant price, grouped-child variant price, or configured external display price. Products without a displayable price sort last. Price ordering rejects a filtered result set with more than one currency because amounts cannot be compared across currencies without an exchange-rate policy. It throws `CatalogPriceOrderingUnsupportedError` with code `CATALOG_PRICE_ORDERING_UNSUPPORTED`; the starter presents this as an unavailable browsing option. Equal prices use the TanCommerce document ID as a deterministic tie-breaker. WooCommerce 11.3.2 uses numeric post IDs for its price-sort tie-break, so TanCommerce IDs with different lexical and numeric order can appear differently.

`browseCatalog` includes a `ratingSummary` only for its returned page items, while `readCatalogProduct` includes the same summary for one published product. It contains the average and count of published, approved reviews. Pending, rejected, unpublished, and invalid ratings are excluded, and review text never enters the public catalog result. `readCatalogProductReviews` separately returns a paginated allowlist of approved, published review text for a published product. It omits moderation state, document publication metadata, and shopper identity. The native CMS `Reviews` collection exposes the moderation fields to staff, with default list columns for product, rating, status, verified-buyer state, and submission time. Staff with publish permission can approve and publish reviews there. A collection validation hook rejects a published review unless its status is approved. Collection and field access continue protecting review content and shopper identity from generic public collection reads. Average-rating sorting follows WooCommerce 11.3.2 order by average descending, count descending, and product ID descending. Canonical digit-only document IDs use numeric descending order. Numeric IDs sort before opaque IDs, which use lexical descending order for a consistent tie-break. The private Store Settings collection supports a store-wide review policy at ID `product-reviews-enabled` and key `product_reviews_enabled`. Legacy `yes`/`no` values remain readable; TanCommerce writes a JSON value containing review availability, verified-owner-only and verified-owner-label policies, and `ratingsEnabled` plus `ratingRequired`. Older JSON values missing the rating keys retain the WooCommerce 11.3.2 defaults for ratings (enabled and required). Missing settings use TanCommerce's documented defaults. Star ratings default to enabled and required, matching WooCommerce 11.3.2; verified-purchase-only defaults to enabled here while WooCommerce 11.3.2 defaults it to disabled. An invalid or unreadable setting suppresses public review output and blocks new submissions. Staff can also turn off reviews per product with **Enable reviews** in the native product editor. Existing product documents without this field retain the enabled default. When either switch is off, catalog rating summaries and review pages are empty, the starter hides the form and review list, and the server rejects review submissions. The per-product control uses TanStack CMS's native collection editor. The store-wide setting uses a staff-only, revision-checked core operation and the starter Review settings route because its private record cannot be published through generic content editing. With a checkout-enabled definition, `tancommerceSubmitProductReview` requires a host-resolved shopper. By default, that shopper must own a matching paid or no-payment-required order; staff can turn off verified-purchase-only eligibility. Fully refunded and cancelled orders are ineligible, while a partially refunded order remains eligible. Every review is saved as pending and is not included in public rating summaries or review pages until staff approve and publish it in the native CMS collection editor. The server derives the verified-buyer flag from matching order evidence. Duplicate submissions for the same shopper and product are rejected, including after rejection. The host's `resolveCartOwner` must resolve a stable identity across checkout and review submission. Review author keys stay private, and field access hides review text and authorship from generic published-document reads. TanStack CMS may still return metadata for a published review document, such as its ID, revision, and publication state. The checkout starter renders approved review text and an optional verified-buyer label. When ratings are enabled, the form accepts a 1–5 star rating; the store can require that rating or make it optional. When ratings are disabled, the form omits the rating control and public review reads hide existing star values and summaries. Unrated approved reviews count in review pagination but not in rating aggregates. It requests ten reviews per page. If the installed core lacks the review-list API, the starter keeps the rating summary and hides the review section and form. Review replies and review notifications remain unsupported. When verified-purchase-only eligibility is disabled, any shopper identified by the host may submit once per product; those reviews remain private and pending until staff approval. Popularity, latest, and relevance ordering remain unsupported. The review list and catalog ordering use in-memory operations and make no catalog-size or query-performance claim.

Staff can edit the **Store reply** field in the native CMS Reviews editor. `readCatalogProductReviews` includes its plain-text `merchantReply` only for approved, published reviews of published products. The starter displays it with the review. See [merchant review replies](./woocommerce-parity/m12-merchant-review-replies.md) for scope and verification.

The settings boundary corresponds to WooCommerce 11.3.2's [`WC_Settings_Products` review defaults](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/admin/settings/class-wc-settings-products.php#L1529-L1634), the product's default `reviews_allowed` value in [`WC_Product`](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/abstracts/abstract-wc-product.php#L2334-L2339), and the official [product reviews guide](https://woocommerce.com/document/product-reviews/), checked on 2026-12-18. TanStack CMS renders and enforces these settings from native [collection and field definitions](https://github.com/TanStack/cms/blob/41e86d5baadbfb75f15354a5ce45a790b9bb54e6/docs/schema/collections-and-fields.md). Verified-owner eligibility and label visibility follow the private store policy. Star-rating enablement and requirement follow the private store policy and the starter enforces both at submission. The CMS number field defaults to zero; TanCommerce uses zero as the private unrated sentinel and never returns it as a shopper rating. Verified-owner-only currently defaults to required, while WooCommerce 11.3.2 defaults it to optional; this remains an explicit behavior difference.

The default-order comparison uses the WooCommerce 11.3.2 [`WC_Query`](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/class-wc-query.php#L3506-L3517) source and the official [product editor settings](https://woocommerce.com/document/managing-products/product-editor-settings/) and [product sorting guidance](https://woocommerce.com/document/managing-products/feature-filter-and-sort-products/), checked on 2026-12-18. TanStack CMS supplies the editor from the [native collection and field schema](https://github.com/TanStack/cms/blob/main/docs/schema/collections-and-fields.md). The numeric field provides merchant control through that editor. A drag-and-drop product list and indexed catalog queries are not part of this slice.

The shopper price options correspond to the [WooCommerce product catalog sorting documentation](https://woocommerce.com/document/woocommerce-customizer/product-catalog/), checked on 2026-12-18. The pinned [WooCommerce 11.3.2 catalog query](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/class-wc-query.php#L3681-L3708) sorts ascending by minimum price then product ID, and descending by maximum price then product ID. TanCommerce follows the min/max price behavior. Its CMS IDs and unpriced-product placement remain explicit differences.

Average-rating sorting corresponds to the pinned [WooCommerce 11.3.2 rating query](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/class-wc-query.php#L3748-L3754) and its official [product reviews guidance](https://woocommerce.com/document/product-reviews/), checked on 2026-12-18. TanCommerce aggregates only public-catalog product IDs through a trusted CMS read, and returns aggregates without review content. CMS field-level read rules protect review fields even when a review document is published, as described in the [collections and fields guide](https://github.com/TanStack/cms/blob/main/docs/schema/collections-and-fields.md), checked against TanStack CMS main revision `41e86d5baadbfb75f15354a5ce45a790b9bb54e6` on 2026-12-18. This does not establish review-workflow or extension parity.

### Customer review requests

Configure `reviewRequests.urlForToken` on the runtime plugin, a server-side mail adapter, and a secure public URL. Staff can then enable delayed review email from the starter's **Review settings** page. Requests are disabled by default, wait seven days by default, and accept delays from 1 to 60 days. Only fulfilled, paid or no-payment-required single-store orders whose checkout attempt records its owning store are eligible. Older attempts are skipped because their store cannot be inferred safely. Marketplace orders are excluded. A queued request is cancelled if the order leaves the fulfilled state, loses eligible payment status, or is deleted. Partial refunds return an explicit unsupported result because TanCommerce does not record refunded quantities per order line. The shopper link is a bearer token stored in a private unpublished collection and carried in the URL fragment, which the starter removes from browser history before making a POST request. The page exposes only eligible product titles and variation SKUs. Rating is required when ratings are enabled, review text is optional, and submitted reviews remain pending unless the matching existing review is already approved. A successful adapter call means the message was accepted by the adapter, not delivered to an inbox. Delivery is at-least-once when an adapter does not honor the stable idempotency key. Manual CMS event dispatch is unsupported because the feature depends on native document events and durable cron scheduling.

This feature is compared with the [WooCommerce 11.3.2 order-review implementation](https://github.com/woocommerce/woocommerce/tree/11.3.2/plugins/woocommerce/src/Internal/OrderReviews) and the official [customer review request feature guide](https://github.com/woocommerce/woocommerce/blob/11.3.2/docs/features/email/customer-review-request.md), checked on 2026-12-19. TanCommerce uses TanStack CMS's pinned [document events and scheduled handlers](https://github.com/TanStack/cms/blob/41e86d5baadbfb75f15354a5ce45a790b9bb54e6/docs/architecture/events-and-hooks.md) and private collection access. Variation attributes, per-line partial-refund eligibility, marketplace review requests, manual event dispatch, and exact WooCommerce email timing remain unsupported. These limitations prevent a complete review-request parity claim.

### Back-in-stock notifications

For a cart-enabled definition, a host can enable `stockNotifications` on `tancommerce()` with a server-side secure URL resolver, a mail adapter, and host-owned admission control. The starter accepts the admission callback through `createStorefrontCms({ stockNotifications: { admit } })`, adds a sign-up form to an out-of-stock product variant, and exposes an action page for the email confirmation and unsubscribe links. The callback receives the request, configured store ID, variant ID, and a digest of the normalized email. Use it to apply the host's abuse and rate limits. Raw shopper email is not passed to admission control.

Sign-up accepts only a currently unavailable published variant whose parent product is published. The response does not disclose whether the address already has a request. A private, unpublished CMS record holds the address and random action token. The shopper must confirm from their email before a restock can notify them. CMS field access prevents generic public reads, and the token is scoped to the configured store. The confirm and unsubscribe pages require an explicit button press, so link scanners do not silently change subscription state. A stock notification is queued only for an observed unavailable-to-available variant update. Delivery rechecks current product and stock state, retries mail failures up to 10 attempts, and passes a stable provider idempotency key. CMS document events and scheduled handlers provide the queue and retry path. Configure automatic durable event dispatch and a transaction-capable storage adapter. Manual event dispatch, a missing mail adapter, an insecure URL, or missing durable scheduling disables sign-up with an explicit configuration error.

This slice is compared with the WooCommerce 11.3.2 [`StockNotifications` source](https://github.com/woocommerce/woocommerce/tree/11.3.2/plugins/woocommerce/src/Internal/StockNotifications), tag revision `aada54f1a9169e352e1bb32be99a5949dbafe6d7`, and the official [Back In Stock Notifications guide](https://woocommerce.com/document/back-in-stock-notifications/), checked on 2026-12-19. TanCommerce uses the pinned TanStack CMS [document-event and scheduled-handler API](https://github.com/TanStack/cms/blob/41e86d5baadbfb75f15354a5ce45a790b9bb54e6/docs/architecture/events-and-hooks.md) and [private collection and field access](https://github.com/TanStack/cms/blob/41e86d5baadbfb75f15354a5ce45a790b9bb54e6/docs/schema/collections-and-fields.md). The comparison keeps the WooCommerce feature distinct from any marketplace add-on.

The current slice does not provide WooCommerce's notification dashboard, filtering or CSV export, manual staff-created notifications, per-product sign-up switch, configurable account requirement, configurable minimum stock threshold, or email template settings. It always uses double opt-in, supports guest addresses, and sends only after inventory is positive or an untracked variant is marked in stock. Stock updates queue up to 25 messages per five-minute scheduled run by default. A mail adapter's successful return means accepted by that adapter, not delivered to an inbox. Retries can duplicate an email if the adapter does not honor its idempotency key or the worker crashes after provider acceptance. Product records are global CMS catalog documents without a built-in tenant owner, so separate tenant catalogs and marketplace seller-specific stock-notification isolation are unresolved. These differences prevent MAIL-04, M03/M12, or WooCommerce core parity claims.

### Filter catalog results

Pass `filters` to `browseCatalog` from trusted server code. For example

```ts
import { browseCatalog } from "tancommerce/catalog";

const result = await browseCatalog({
  page: 1,
  pageSize: 12,
  filters: {
    price: { currency: "USD", minAmount: 500, maxAmount: 2500 },
    availability: "purchasable",
    minRating: 4,
  },
});
```

Each call applies its own filters before sorting and pagination. Price bounds are inclusive integer minor units in the specified supported currency. A single published variant, grouped child variant, or configured external display price must satisfy both bounds. Active sale prices are used. Currency conversion is unsupported. At least one bound is required. Invalid bounds, currencies, availability values, and ratings outside the whole-number range 1–5 throw a `RangeError`.

The current catalog filter contract version is 2. Version 1 packages support the legacy scalar values `purchasable` and `unavailable`; version 2 retains them and also accepts `in-stock`, `out-of-stock`, and `on-backorder` as a scalar or array of selected states. Array selections are ORed: a product matches when any public variant has any selected state. A product with mixed variant states may match more than one selection. An empty array imposes no availability restriction.

```ts
const results = await browseCatalog({
  page: 1,
  filters: { availability: ["in-stock", "on-backorder"] },
});
```

External products match `in-stock`; grouped products match when an eligible child variant matches. Price and availability filters apply across public product variants, so different variants may satisfy the two filters. Ratings use published, approved reviews only and follow the store and product review settings. Products without a qualifying rating are excluded. Catalog visibility and the merchant's hide-out-of-stock setting still apply.

This API supplies per-query filtering for host storefronts. The starter offers price, availability and minimum-rating controls, with filter values preserved in pagination and search links. It requires the matching core filter contract and hides controls for older versions. Attribute filters, dynamic facet counts, and indexed queries remain outside this slice. See the [WooCommerce filter guidance](https://woocommerce.com/document/woocommerce-store-editing/customizing-shop-page-catalog/filter-products/) and [Product Collection block guidance](https://woocommerce.com/document/woocommerce-store-editing/customizing-shop-page-catalog/product-collection-block/), checked 2026-12-23.

### Product catalog visibility

In the CMS product editor, staff can set **Catalog visibility** to Shop and search, Shop only, Search only, or Direct link only. `readCatalog()` returns `visible` and `catalog` products. A non-empty search query returns `visible` and `search` products. Hidden products are omitted from both results and remain available through `readCatalogProduct(id)` when published. Direct lookup still returns `null` for unpublished products. Existing products without this field keep the `visible` default, and an invalid stored value is omitted from storefront results. The value is public product metadata and only staff can change it through the product collection.

This follows the four catalog modes in the WooCommerce 11.3.2 [`WC_Product` source](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/abstracts/abstract-wc-product.php) and the current [product editor guidance](https://woocommerce.com/document/managing-products/product-editor-settings/), checked on 2026-12-18. TanStack CMS renders the field from the native collection schema. Password-protected and private WordPress product visibility are not implemented by this field.

### Stock visibility and quantity display

Staff can configure **Stock display** in the starter admin. The private `store_settings` record with id `stock-display` and key `stock_display` stores `hideOutOfStock`, `stockDisplayFormat` (`always`, `low_amount`, or `no_amount`), and `lowStockThreshold`. Missing settings preserve WooCommerce's 11.3.2 defaults: do not hide out-of-stock products, always display tracked quantities, and use a low-stock threshold of 2. Reads and saves use staff-authorized core operations with revision checks and atomic storage. Invalid stored settings fail closed with an explicit error.

`readCatalog()` and `browseCatalog()` filter out-of-stock simple and variable products from shop, category, tag, search, and paginated results when hiding is enabled. A grouped parent remains visible while a published eligible simple child is in stock. Published direct product URLs remain accessible. The public `CatalogVariant.stockDisplay` value contains a quantity only when the selected format allows it. `low_amount` exposes quantities at or below the configured threshold and omits higher quantities. `no_amount` omits all quantities while retaining availability status. The starter renders the resulting label on catalog and product pages.

This slice is compared with WooCommerce 11.3.2 [`WC_Settings_Products::get_settings_for_inventory_section`](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/admin/settings/class-wc-settings-products.php#L231-L357), pinned tag revision `aada54f1a9169e352e1bb32be99a5949dbafe6d7`, and the official [Products Settings guide](https://woocommerce.com/document/configuring-woocommerce-settings/products/), checked on 2026-12-19. The settings use TanStack CMS's private collection and field access and server-side validation, with a starter route inside the CMS admin shell. The route and operations follow the CMS's [schema, collection access, and validation guidance](https://github.com/TanStack/cms/blob/41e86d5baadbfb75f15354a5ce45a790b9bb54e6/docs/schema/collections-and-fields.md) and pinned [`AdminShell` contract](https://github.com/TanStack/cms/blob/41e86d5baadbfb75f15354a5ce45a790b9bb54e6/docs/api/cms-ui-react.md#adminshell). The CMS's separate [e-commerce storefront starter](https://github.com/TanStack/cms/tree/main/starters/ecommerce-storefront) is a small seam example and leaves inventory incomplete; stock policy and storefront behavior remain in TanCommerce.

WooCommerce can hide out-of-stock variations from a variable product's option list under stock-management conditions. TanCommerce retains published out-of-stock variations on direct product pages so the separate back-in-stock sign-up can remain available. External products have no TanCommerce stock model and remain visible. Stock reservation and managed-stock backorder behavior are described separately below. These remaining differences prevent CAT-008 and M03 parity claims.

### Merchant low-stock email alerts

For a cart-enabled definition, CMS staff can enable low-stock and out-of-stock email alerts, set their separate thresholds, and enter up to ten shared private recipient addresses in the starter's **Stock alerts** admin page. A tracked variant crossing from above a threshold to at or below it queues one private delivery record. The out-of-stock threshold may be zero or a positive integer. When one inventory update crosses both configured ranges, the out-of-stock notice takes precedence. Editing an already-low or already-out-of-stock variant does not send another notice. Changes to untracked inventory do not queue merchant alerts.

For tracked variants, the configured out-of-stock threshold also defines shopper availability. A quantity at or below the threshold is unavailable in the catalog, cart, and checkout, regardless of whether the merchant email switch is enabled. Untracked variants continue to use their explicit stock status. Threshold settings are read from the private CMS store settings and are not exposed to public catalog responses.

For low-stock email alerts, staff may enable a product-level amount and optionally override it on an individual variant. The effective alert amount is variant override, then product override, then the store-wide low-stock setting. These private fields use the native CMS product and variant editors. The explicit override switches preserve an intentional amount of zero while allowing disabled overrides to inherit. The out-of-stock threshold remains store-wide and controls availability as described above.

Staff may also enable merchant backorder emails from **Stock alerts**. This switch defaults to enabled, while low-stock and out-of-stock alert switches default to disabled. The staff-configured recipient list is empty by default, so no mail is sent until staff enter recipients and the host supplies a mail adapter. When a persisted order creates a backorder under a consumed checkout whose server-stored policy permits it, core queues one private notice per affected variant and includes the order number, product, SKU when available, and backordered quantity. Retries use the same durable queue and idempotency key as inventory threshold alerts. A public or incomplete order record, an unconsumed checkout, or a checkout policy that disallows backorders cannot create a notice. This sends a merchant notice. The separate shopper notice for managed `notify` backorders is described below. Host-administrator recipient discovery, provider acceptance, inbox delivery, and released-artifact behavior remain unverified or unsupported.

The queue is private and revision-safe. A scheduled CMS handler claims up to 25 due records per five-minute run, passes a stable idempotency key to the host mail adapter, and retries failures with increasing delay up to ten attempts. Without a configured mail adapter, alerts remain queued and the admin screen reports that delivery is unavailable. A successful adapter return confirms acceptance by that adapter only. If a provider accepts a message before a worker crashes, adapters that ignore the idempotency key can send a duplicate on retry. WooCommerce 11.3.2 defaults its low-stock, out-of-stock, and backorder notification switches to enabled and uses the administrator email as recipient. TanCommerce defaults low-stock and out-of-stock alerts off, backorder alerts on, and recipients empty, so staff must configure delivery. Shopper notices for manually assigned stock status changes or untracked inventory, alert dashboard/filter/export tools, tenant-specific product ownership, proof of host inbox delivery, and released-artifact verification remain unsupported. Shopper back-in-stock subscriptions remain a separate behavior.

TanCommerce's stock alert controls are compared with the official WooCommerce [Product Settings guide](https://woocommerce.com/document/configuring-woocommerce-settings/products/) and tagged WooCommerce 11.3.2 [`WC_Settings_Products`](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/admin/settings/class-wc-settings-products.php#L250-L375), [`wc_get_low_stock_amount`](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/wc-stock-functions.php#L2120-L2162), and [`wc_reduce_stock_levels`](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/wc-stock-functions.php), checked on 2026-12-19. WooCommerce supports separate low-stock, out-of-stock, and backorder email switches and a shared recipient setting. Its product editor resolves a variation low-stock override, then its parent product, then the store setting. TanCommerce follows that precedence for low-stock alerts and queues a merchant backorder notice when a permitted order records a backordered quantity. TanCommerce requires staff to enter recipients instead of deriving the host administrator email. Local tests verify queueing, disabled-setting behavior, policy checks, public redaction, retry, and duplicate suppression. Generated-starter testing does not verify external email delivery, a released package, or a representative merchant host.

This bounded CAT-007 behavior is compared with the WooCommerce 11.3.2 product inventory settings in the tagged [`WC_Settings_Products` source](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/admin/settings/class-wc-settings-products.php#L250-L375) and the official [Products Settings guide](https://woocommerce.com/document/configuring-woocommerce-settings/products/), checked on 2026-12-19. The starter uses the pinned TanStack CMS [`AdminShell`](https://github.com/TanStack/cms/blob/41e86d5baadbfb75f15354a5ce45a790b9bb54e6/docs/api/cms-ui-react.md#adminshell), while durable event delivery follows the pinned [events and scheduled-handler API](https://github.com/TanStack/cms/blob/41e86d5baadbfb75f15354a5ce45a790b9bb54e6/docs/architecture/events-and-hooks.md). This does not establish the rest of CAT-007 or M03.

### Merchant stock hold duration

For a cart-enabled definition, CMS staff can set a positive whole-number hold duration in minutes from the starter's **Stock hold** admin page. New confirmed unpaid checkouts use the saved policy, defaulting to 60 minutes. Each checkout attempt records its absolute stock reservation expiry, so changing the setting does not rewrite active holds. The private setting uses staff-authorized operations, a revision check, and atomic CMS storage. Shopper-supplied hold values are rejected.

The stock reservation expiry is distinct from the persisted Stripe Checkout Session expiry. A verified terminal provider outcome releases the reservation earlier when applicable. A verified payment that arrives after the stock hold expires is recorded and uses the existing all-lines atomic fulfillment check. If stock was claimed by another checkout, the paid order is retained with a staff-visible fulfillment exception and inventory is unchanged. Paystack and Flutterwave use their own provider session windows; the hold setting does not change those provider contracts.

This behavior is compared with WooCommerce 11.3.2's [`woocommerce_hold_stock_minutes` setting](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/admin/settings/class-wc-settings-products.php#L1685-L1708), [`wc_reserve_stock_for_order`](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/wc-stock-functions.php#L2013-L2045), and [`ReserveStock::reserve_stock_for_order`](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/src/Checkout/Helpers/ReserveStock.php#L1674-L1721), plus the official [Products Settings guide](https://woocommerce.com/document/configuring-woocommerce-settings/products/), checked on 2026-12-19. The starter route uses TanStack CMS's pinned [`AdminShell`](https://github.com/TanStack/cms/blob/41e86d5baadbfb75f15354a5ce45a790b9bb54e6/docs/api/cms-ui-react.md#adminshell) and [operation registry](https://github.com/TanStack/cms/blob/41e86d5baadbfb75f15354a5ce45a790b9bb54e6/docs/mcp/operations-registry.md). Disabled or zero-minute holds are unsupported because TanCommerce requires an active reservation to prevent concurrent overselling. Provider-specific expiration settings, automatic unpaid-order cancellation and status transitions, host inbox delivery, and released-artifact behavior remain separate gaps. This slice does not complete CAT-007, CAT-017, M03, or M08.

The stock hold duration is stored as private store settings and read inside the checkout transaction after acquiring the settings collection lock. The setting operation rejects non-staff sessions, malformed values, stale revisions, and storage modes without atomic transactions and collection locks. Values are bounded against the CMS runtime's supported date range when saved and checked again when a reservation is created. A provider's payment expiry is never used as the inventory hold deadline.

### Managed-stock backorders

For tracked variants, the native CMS product editor sets a private default backorder policy. The variant editor defaults to **Use product default** and offers **Do not allow**, **Allow, but notify shopper**, and **Allow** as overrides. A missing legacy variant policy also inherits the product default. Existing variants that saved the former **Do not allow** default keep that explicit policy until a merchant selects **Use product default**. This preserves prior merchant choices without an unsafe bulk migration. The product default is **Do not allow**. Each variant keeps its own inventory quantity. TanCommerce does not provide WooCommerce's parent-managed shared stock mode. The effective policy is validated when saved, is not accepted from shopper cart data, and contributes to the checkout quote version. A changed policy therefore makes an existing quote stale. Checkout reservations retain the effective policy snapshot and separate physically reserved units from `backorderedQuantity`. Competing checkouts can reserve only the remaining physical quantity. Stripe, registered-provider, and offline settlement recheck inventory under transaction locks, decrement only available stock, and store any shortfall on the order without reducing physical inventory below zero. A late payment can become a backorder only when the saved policy permits it. Zero-total orders use the same allocation. The `notify` policy exposes `onBackorder` in public catalog data when tracked quantity is zero and the starter product detail page shows that signal. When a shopper's cart quantity exceeds current tracked stock, cart and checkout views show a shopper-safe notice for effective `notify` policies without exposing inventory or the private policy. The notice is a current estimate, and the final allocation is checked at checkout. Shopper, guest-recovery, and staff order details show the order's backordered quantity. Marketplace checkout rejects orders with any backordered quantity until marketplace allocation and seller recovery support it.

This bounded single-store path is compared with WooCommerce 11.3.2 tagged [`WC_Product` backorder policy](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/abstracts/abstract-wc-product.php), [`WC_Product_Variation` inheritance behavior](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/class-wc-product-variation.php), and [stock functions](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/wc-stock-functions.php), plus the official [Product Editor settings](https://woocommerce.com/document/managing-products/product-editor-settings/), checked on 2026-12-19. WooCommerce's variation policy inherits from its parent when stock is managed by the parent. TanCommerce offers a product policy default for independently tracked variants, while parent-managed shared inventory remains unsupported. WooCommerce's **Allow, but notify customer** mode displays notices on product, block cart and checkout, order, and customer email surfaces. TanCommerce now presents a current shopper-safe stock notice on cart and checkout, records backordered quantities on order surfaces, and queues a private shopper email for persisted tracked backorders with the `notify` policy and a valid checkout email. The email lists product names and quantities and gives no estimated dispatch date. It is sent only when the host configures a mail adapter and runs CMS event and scheduled-handler dispatch. `allow`, missing email, and untracked manual `on_backorder` stock do not send this notice. The durable queue deduplicates by store and order, retries failures up to ten times, and supplies a stable adapter idempotency key. A successful adapter return confirms adapter acceptance only. A duplicate remains possible if a provider accepts a message before a worker fails and the adapter ignores that key. TanCommerce does not track expected restock or supplier fulfillment, implement backordered-quantity fulfillment or refund/restock, or reproduce WooCommerce's negative stock quantities. Managed backorders remain unavailable in marketplace checkout. The fields and server validation use TanStack CMS's native [collection and field schema](https://github.com/TanStack/cms/blob/41e86d5baadbfb75f15354a5ce45a790b9bb54e6/docs/schema/collections-and-fields.md); no upstream CMS change is required. These differences mean this behavior does not complete CAT-007, CAT-017, M03, or M08. Host inbox delivery, released-artifact, and production evidence remain separate gates.

### Customer order confirmations

For single-store checkout, TanCommerce sends a plain-text confirmation after the saved order and its consumed checkout reservation agree on payment status, amount, and currency. Paid orders receive a payment confirmation. Zero-total orders receive an order confirmation that states no payment was due. Pending or unpaid orders, refunded orders, invalid or missing customer email addresses, and orders whose checkout evidence does not match are not sent. Delivery uses TanStack CMS's pinned [document-event API](https://github.com/TanStack/cms/blob/41e86d5baadbfb75f15354a5ce45a790b9bb54e6/docs/architecture/events-and-hooks.md) with up to ten attempts and a stable mail-adapter idempotency key. The handler reads saved commerce records and does not change payment or inventory state. Hosts must configure a mail adapter and run or schedule CMS event dispatch. Adapter acceptance does not prove inbox delivery, and duplicate suppression depends on the adapter honoring its idempotency key.

When host-authorized staff completes an eligible single-store order, TanCommerce sends a second plain-text notice after the order changes to `fulfilled`. The handler verifies the persisted order against its consumed checkout reservation, excludes marketplace orders, and reuses a stable idempotency key on event retry. The message includes the order number and completion status. It does not include order lines or shipment tracking. Registration requires the host's `orderAdministration` configuration.

These are bounded pieces of WooCommerce's [order email notifications](https://woocommerce.com/document/configuring-woocommerce-settings/emails/) for the WooCommerce 11.3.2 core baseline, checked on 2026-12-19. Refund, cancellation, account, password-reset, sender/reply-to settings, templates, preview, real inbox, and released-artifact behavior remain separate gaps. Completion email settings and message detail are also incomplete. These slices do not complete MAIL-01, MAIL-02, MAIL-03, M12, or M08.

### Regular and sale prices

`product_variant.priceCents` is the regular price in integer minor units. To offer a sale, enable `salePriceEnabled` and enter the digits of `salePriceCents` in minor units. The text field is validated as a non-negative whole number so an empty optional numeric field cannot be mistaken for a free sale. Staff may also set `saleStartsOn` and `saleEndsOn`. An unset start date makes a lower sale price active immediately. An unset end date leaves it active until the sale price is removed. Calendar dates are evaluated in the private `store_settings` record with id `time-zone`, key `time_zone`, and an IANA time-zone value such as `America/New_York`. Stores without the setting use UTC. Start dates begin at local midnight and end dates include the full local date through 11:59 pm. Invalid zones, sale amounts that are not lower than the regular amount, malformed dates, and reversed date ranges are rejected.

The server returns the active sale as the catalog `price`, with `regularPrice` and `onSale` present only while the sale is active. Cart updates and checkout quotes recalculate the amount from the private variant document and current store time zone. A sale boundary crossed after a cart was saved appears as a quote price change and must be reviewed before checkout. The sale schedule and store time-zone record remain staff-only. This uses TanStack CMS's native `date` field and the existing private settings collection, with no custom admin route. WooCommerce 11.3.2 supports regular and sale prices per variation and scheduled local-calendar dates. Its product editor describes the end date as expiring at 11:59 pm. See the official [product editor guide](https://woocommerce.com/document/managing-products/product-editor-settings/) and the pinned [`WC_Product::is_on_sale` implementation](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/abstracts/abstract-wc-product.php). CMS date fields follow the [collections and fields API](https://github.com/TanStack/cms/blob/main/docs/schema/collections-and-fields.md) at the CMS revision pinned by this TanCommerce workspace.

## Checkout requirements

For a custom storefront using Stripe's Payment Element with Checkout Sessions, set
`stripeCheckout.paymentElement.publishableKey` to the public key for the configured Stripe
account and mode. After the shopper confirms their quote, call the normal
`tancommerceStartCheckout` operation. It returns `checkoutId` and a `paymentElement`
object with `publishableKey`, `clientSecret`, and `returnUrl` for Stripe.js. Keep the
client secret in browser memory for that checkout and out of logs and persistent storage.
The operation reuses the same open session on retry. Stripe confirmation and the normal
webhook settle the saved quote. See [Stripe's Payment Element guide](https://docs.stripe.com/payments/accept-a-payment).
Use the hosted URL response when Payment Element mode is absent.

Checkout amounts are calculated on the server. Client-sent prices and totals do not determine what is charged. A hosted store needs storage that supports atomic transactions and collection locks. Use the transaction-capable PostgreSQL adapter for hosted checkout. PGlite is for local development.

The host must provide the shopper session resolver, server-only Stripe credentials, checkout URLs, and the original Stripe webhook request. Use `resolveAdjustments` for host-specific discounts, taxes, destination validation, and shipping rates. The callback's items include the current product's server-derived `taxStatus` (`taxable`, `shipping`, or `none`) and `taxClass` slug, with an empty class representing WooCommerce's standard class. Product variants inherit this metadata from their parent product. These staff-only fields are omitted from public catalog, cart, and quote data, and the quote version changes when they change. Staff manage additional classes in the private `tax_class` collection. A non-empty product class must match a published class, otherwise checkout fails before trusted pricing or payment. The product field remains a slug entry, so staff choose its value from the class catalog. The starter tax resolver can use private store tax settings for the address basis and price basis, or the host can override either with server callbacks. Validate any shopper-provided location before using it. TanCommerce does not provide tax registration or advice, live carrier rates, or a hosted application. Keep payment secrets out of CMS documents and browser code.

For existing Stripe saved cards, the host may set `stripeCheckout.resolveStripeCustomerId({ request, owner })`. Resolve the current host-authenticated shopper to a Stripe Customer in the account configured by `STRIPE_SECRET_KEY`; return `null` for guests or shoppers without a Customer. TanCommerce never accepts the Customer ID from checkout input. Stripe-hosted Checkout receives the mapped Customer and shows cards that Stripe permits to be redisplayed (`allow_redisplay=always`); it does not expose card details to the host. The host mapping is stored with the private checkout attempt so a retry cannot silently switch Customers. This path does not create or manage Stripe Customers, save a newly entered card, or expose saved methods from Paystack, Flutterwave, or marketplace checkout. A failed or changed mapping must be resolved by the host before retrying that checkout.

### Virtual products and shipping

For a simple product, staff can set the staff-only `product.virtual` field. For a variable product, staff set `product_variant.virtual` on each variation. Legacy `productType: "digital"` products continue to require no shipping. Checkout resolves shipping eligibility from current private CMS records, never from shopper cart data. The quote's `shippingRequired` value is false for a virtual-only cart, with zero shipping, no shipping options, and no required method selection. A mixed cart retains shipping for physical lines only, including their quantity, merchandise cost, weight, and shipping class in rate calculations. The core adjustment callback receives a server-derived `requiresShipping` marker on each item so host code can restrict its shipping calculation to physical lines. The starter passes only shippable line items to its host shipping resolver and does not call that resolver for a virtual-only cart. Core rejects a nonzero shipping amount or method selection for a virtual-only cart. The starter checkout also omits the shipping summary row. These fields use TanStack CMS collection definitions and staff-only field access, so no custom admin route or shopper-editable shipping flag is needed. This covers shipping eligibility only. Download delivery and entitlements remain in the separate digital-products milestone. The behavior is compared with the official [WooCommerce product editor guidance](https://woocommerce.com/document/managing-products/product-editor-settings/), which makes virtual status available to simple products and individual variations and keeps physical lines shippable in a mixed cart.

### Checkout destination

For a checkout location, a shopper can call `tancommerceSetCheckoutDestination` with a country and optional region, postcode, and city, or pass `null` to clear it. The value is stored privately on that shopper's cart and returned only through the owner's cart operations. It is passed to the host as `checkoutDestination`, is used for shipping-zone selection, and can be selected as the tax location by store policy. Changing it clears a saved shipping selection and invalidates a quote created for the previous cart revision. A separate `tancommerceSetCheckoutBillingDestination` operation stores the same limited location shape as `billingDestination`. It is used for tax only when the store selects the billing basis, preserves a selected shipping method, and remains private to the cart owner. Changing either location invalidates the reviewed quote. Neither value contains tax rates, shipping prices, or payment data, and neither is a full billing or delivery address.

The private `store_settings` collection accepts tax policy and display records. `tax_calculation_based_on` uses id `tax-calculation-based-on` and value `shipping`, `billing`, or `base`. `shop_tax_address` uses id `shop-tax-address` and a JSON value such as `{"country":"US","region":"CA","postcode":"94103","city":"San Francisco"}`. `prices_include_tax` uses id `prices-include-tax` and value `yes` or `no`. `tax_round_at_subtotal` uses id `tax-round-at-subtotal` and value `yes` or `no`, defaulting to `no`. It selects subtotal or per-line rounding for checkout tax. `tax_display_shop` and `tax_display_cart` use ids `tax-display-shop` and `tax-display-cart`, each with value `inclusive` or `exclusive`; both default to the entered catalog price basis. `tax_total_display` uses id `tax-total-display` and value `itemized` or `single`, defaulting to `itemized`. `price_display_suffix` uses id `price-display-suffix` and a literal value up to 256 characters. Dynamic `{price_including_tax}` and `{price_excluding_tax}` tokens are not supported. Missing basis and price records default to `shipping` and exclusive catalog prices. Selecting `base` without a valid shop tax location fails closed. Invalid settings also fail closed. Only settings that affect calculation, including address basis, shop tax address, entered price basis, and rounding, contribute to the checkout quote version. Display choices do not change the payable quote. These settings use TanStack CMS's native staff-only Store Settings collection and fields, with no separate administration screen.

The starter includes an optional checkout destination form controlled by `TANCOMMERCE_CHECKOUT_DESTINATION_INPUT=true` and a separate billing location form controlled by `TANCOMMERCE_CHECKOUT_BILLING_DESTINATION_INPUT=true`. A billing-based store must enable the latter so the shopper can provide the location required for tax calculation. These forms collect tax and shipping location fields only. They do not collect full billing or delivery addresses or maintain customer account addresses. WooCommerce's location-based tax setting is documented in the official [tax setup guide](https://woocommerce.com/document/setting-up-taxes-in-woocommerce/) and the pinned [11.3.2 tax settings source](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/admin/settings/views/settings-tax.php#L60-L64). The starter helper selects rates against the configured country, region, postcode, and city. Automatic tax services, tax jurisdiction registration, and WooCommerce's local-pickup tax-basis override are not included in this slice.

### Offline payment methods

The checkout-enabled definition includes private settings and receipt collections for bank transfer, cheque, and cash on delivery. Enable their operations by passing `offlinePayments.authorize` to `tancommerce()` alongside `resolveCartOwner`. The callback receives the authenticated CMS staff session, request, store key, action, and, for order actions, the known order ID. Delegate the decision to the host's commerce permission policy. The methods are disabled until authorized staff save valid settings through `tancommerceSaveOfflinePaymentSettings`.

After a shopper confirms a positive-total quote, `tancommerceListOfflinePaymentMethods` returns only enabled methods eligible for that checkout. `tancommerceCreateOfflineOrder` accepts only the checkout ID and method, then creates one order from the server-confirmed quote and records the selected method's settings with the order. Bank-transfer and cheque orders stay unpaid until authorized staff record an out-of-band observation for the exact full amount cleared. Cash-on-delivery orders stay unpaid until authorized staff record an out-of-band observation for the exact amount collected. Repeated receipt requests return the existing observation without another inventory or fulfillment effect.

Shopper order reads are scoped to the host-resolved shopper identity. Staff order reads require a known order ID and the host authorization callback. Generic collection access to offline settings and receipts is denied. Offline methods fail closed for marketplace checkout. Refund requests report that manual reconciliation is required and do not call a payment provider or mark funds as returned. Hosts remain responsible for the settings and receipt screens, shopper and staff authentication, order discovery, payment notifications, and external bank or cash verification. This core API slice does not establish a starter UI, automated receipt matching, partial receipts, marketplace settlement, or provider refund behavior.

### Coupon item limits

Staff can set **Starts At** on a coupon to schedule when an active code becomes eligible.
The server compares the saved instant with its current clock during coupon application, quote
pricing, and checkout confirmation. Leave the start blank for immediate availability.
A scheduled start must be at or before **Expires At** when both are set.

Staff can set `limitUsageToItems` on a coupon. Zero means no item limit. Percentage and fixed-product coupons apply their discount to at most that many eligible units, starting with the highest unit price and retaining cart order for equal prices. Fixed-cart discounts ignore the item limit and distribute per-unit remainders in the same price order. Core uses the current private rule when it reprices a quote, and a coupon rule change invalidates the reviewed quote. Compatible coupons retain shopper application order in cart state, checkout quotes, host resolver inputs, and order snapshots. An `individualUse` coupon replaces the current cart coupons after validation and prevents a later coupon from stacking. Duplicate codes and incompatible coupon combinations fail without changing the cart. Carts retain `couponCodes` in order and keep `couponCode` as a first-code compatibility field. Quotes and paid-order snapshots retain all validated coupon allocations.

Core calculates multiple coupons using WooCommerce 11.3.2's type priority (`fixed_product`, `percent`, then `fixed_cart`) and ascending item-limit priority. Staff can configure the private `store_settings` record with id `coupon-calculation`, key `coupon_calculation`, and value `independent` or `sequential`. A missing or deleted setting defaults to `independent`, matching WooCommerce's default. Independent mode orders remaining ties by amount ascending and then CMS document ID descending. Sequential mode uses shopper application order for coupons with the same type and item limit, and percentage coupons calculate against the remaining discounted amount. For carts with multiple coupons, each quote and checkout reservation records the applied mode, setting revision, and calculation order. A setting change therefore invalidates a quote reviewed under the previous calculation policy. The setting uses the CMS-native staff-only collection and fields, with no separate admin screen.

Staff can enable or disable coupon codes through the private `store_settings` record with id `coupon-enabled`, key `coupon_enabled`, and value `yes` or `no`. Missing or deleted settings default to `yes`, matching WooCommerce 11.3.2. Disabled coupons cannot be applied or used to price a checkout quote. Shoppers can still remove coupon codes from their cart, and a failed application leaves the cart unchanged. Each priced coupon records the setting revision in its quote and checkout reservation, so a policy change invalidates a reviewed quote. This setting uses the CMS-native staff-only collection and fields, without a separate admin screen. Coupon enablement can be configured in storage, but the starter does not yet provide a merchant-facing control. See the [WooCommerce 11.3.2 coupon setting](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/admin/settings/class-wc-settings-general.php#L1575-L1593) and official [coupon management guide](https://woocommerce.com/document/coupon-management/).

Staff can set `excludeSaleItems` on a coupon. It defaults to `false` for existing rules. When enabled, application and checkout reject the coupon if any cart line has an active sale price, including a mixed cart with regular-priced items. The active sale state is calculated from the private variant schedule and current store time zone on the server. It is not stored in cart items or accepted from the shopper. A scheduled sale that begins while the coupon is in the cart therefore blocks checkout until the sale ends or the shopper removes the coupon. This follows WooCommerce 11.3.2's cart-level [`validate_coupon_sale_items`](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/class-wc-discounts.php#L929-L955) check and per-product [`is_valid_for_product`](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/class-wc-coupon.php#L1021-L1060) rule.

Run `scripts/reference/woocommerce-11.3.2-coupon-sale-items.sh` to extract and execute the tagged cart validator with PHP 8.3 and minimal WordPress stubs. Its reference cases cover the disabled default, regular-priced carts, and rejection of sale-only and mixed carts.

Coupons can target a whole product or selected product variants. The staff-only `includedProductIds` and `excludedProductIds` relations target the parent product and therefore apply to all of its variants. The CMS-native `variantRestrictions` group contains the staff-only `includedVariantIds` and `excludedVariantIds` relations for targeting individual `product_variant` records. A selected variant can qualify for or be excluded from a product discount while sibling variants remain unaffected. The group keeps those selectors in the coupon editor without adding more list columns. A fixed-cart coupon requires an included target to appear in the cart, rejects the cart if any excluded target is present, and otherwise distributes its discount across all cart lines. Checkout resolves variant and parent IDs from the current server-side catalog. Updating a coupon target changes its rule revision and invalidates a reviewed quote. The comparison follows the WooCommerce 11.3.2 [coupon product selector](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/admin/meta-boxes/class-wc-meta-box-coupon-data.php#L191-L209), [per-product matcher](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/class-wc-coupon.php#L1021-L1060), [fixed-cart inclusion validator](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/class-wc-discounts.php#L820-L859), and [fixed-cart exclusion validator](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/class-wc-discounts.php#L1046-L1097).

Run `scripts/reference/woocommerce-11.3.2-coupon-product-targets.sh` to execute the tagged product and fixed-cart validators with PHP 8.3 and minimal WordPress stubs. It covers variation inclusion, parent-product matching, variation exclusion, fixed-cart rejection, and sibling-variant behavior. TanCommerce uses CMS document IDs, so WooCommerce numeric product and variation IDs require explicit mapping during migration.

Staff can create terms in the native **Product Brands** collection and assign them to products in the CMS. This uses TanStack CMS's collection and relation fields, which the host admin can render through its existing generated forms and lists, as described in the [collections and fields guidance](https://github.com/TanStack/cms/blob/main/docs/schema/collections-and-fields.md). The product's brand relations and coupon included/excluded brand rules are staff-only fields. TanCommerce resolves product brands from current server-side catalog documents. Generic public product reads omit brand assignments, and checkout quote versions include the assignment snapshot when coupons are applied. Percentage and fixed-product coupons apply only to lines that satisfy brand inclusion and exclusion rules. A fixed-cart coupon requires an included brand to appear in the cart, rejects the whole coupon if any excluded brand appears, then distributes its discount across all cart lines. This follows the tagged [WooCommerce 11.3.2 brand coupon filter](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/class-wc-brands-coupons.php) together with [WooCommerce fixed-cart item selection](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/class-wc-discounts.php#L314-L337). The brand filter source describes itself as internal to WooCommerce's Brands package, so this support covers coupon brand eligibility only. It does not establish parity for the Brands extension's complete authoring, display, archive, or migration behavior.

Run `scripts/reference/woocommerce-11.3.2-brands-coupons.sh` to execute the tagged WooCommerce brand validator and per-product brand filter with PHP 8.3 and minimal WordPress stubs. The core checkout tests cover mixed-brand product discounts, fixed-cart rejection and allocation, public-field redaction, and a brand change after quote review. Marketplace coupon allocation, storefront brand filtering, and coupon targets that differ by extension hooks remain unsupported or unverified.

Percentage coupons floor each line, round the cart-wide target half down, then distribute any remaining minor units across eligible quantities in descending unit-price order. These steps match the tested WooCommerce 11.3.2 process. The implementation was checked against the executable tagged `WC_Discounts` methods and `NumberUtil`, including tiny line totals, a partial quantity limit, and sequential pricing. This establishes the tested standard coupon arithmetic only. WooCommerce uses its numeric post ID for the final same-priority coupon tie-break, while TanCommerce uses lexicographic CMS document IDs. WooCommerce hooks, custom coupon types, non-two-decimal currencies and large floating-point edge values remain unsupported or unverified. See the [WooCommerce 11.3.2 coupon settings](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/admin/settings/class-wc-settings-general.php#L1575-L1612), [coupon ordering source](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/class-wc-cart-totals.php#L2636-L2752), [discount item sorting](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/class-wc-discounts.php#L56-L65), [price comparator](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/class-wc-discounts.php#L294-L301), [discount calculation source](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/class-wc-discounts.php#L2769-L2846), [rounding mode](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/class-woocommerce.php#L565-L570), [`wc_round_discount`](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/wc-core-functions.php#L2494-L2502), [NumberUtil rounding](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/src/Utilities/NumberUtil.php#L45-L56), and official [coupon management guide](https://woocommerce.com/document/coupon-management/).

Marketplace hosts can opt into merchandise coupons with `marketplace.resolveCouponOwners`.
Return the marketplace ID and one owner per cart variant from the same trusted data source
as `marketplace.resolve`. Use the existing checkout lock to protect that data during confirmation.
Staff set **Marketplace Seller** on a coupon to target one seller in that marketplace. Coupons
without a seller target platform-owned lines. TanCommerce verifies that the final ownership
matches the pricing lookup and assigns each discount to its priced order line. Configure
`marketplaceSellerView.resolveCouponAccess` to authorize seller self-service inside the
CMS transaction. The seller portal at `/seller/coupons` supports listing, creating,
editing, and disabling merchandise coupons. The host resolves both the seller and
marketplace from the signed-in session, and checkout uses the saved scope. Coupon codes
stay fixed after creation to preserve usage history. Seller-funded merchandise discounts reduce
that seller's commission basis and settlement amount. A refund uses the saved discounted
seller share when calculating the corresponding recovery amount.

For seller-scoped free shipping, enable `marketplace.sellerFreeShipping` and use
`marketplaceFreeShippingSellerIds` in the checkout adjustment resolver. Return
`marketplaceShippingPackages` with each package's shippable variant IDs, regular price,
and effective price. Each package must contain one seller's or the platform's lines.
The resolver uses effective shipping for tax. TanCommerce verifies the waiver, coverage
of the shippable cart, and the shipping total. Seller coupon waivers apply to their
verified packages. The saved package retains its ID, effective shipping charge, and carrier.

Hosts can enable `marketplace.allocateSellerShipping` to credit the verified package charge
to its seller. This uses the same package evidence for orders with or without a waiver.
Commission is calculated on merchandise; the shipping amount is added to the seller share.
Partial marketplace shipping refunds supply `shippingPackages` with package IDs and amounts
that add up to the requested shipping refund. Full refunds use the remaining balances on all
packages. Seller recovery follows the refunded package owner.

Hosts can enable `marketplace.allocateSellerTax` to credit verified exclusive merchandise
tax to the seller that owns each line. Shipping tax also requires
`marketplace.allocateSellerShipping` and server-resolved package tax amounts that add up
to the verified shipping tax. Tax stays with the platform by default. Partial marketplace
tax refunds on orders with seller tax allocation supply `taxComponents` with component IDs
from the saved allocation and minor-unit amounts that add up to the requested tax refund.
Full refunds use each component's remaining balance.

With `marketplace.allocateSellerTax` enabled, inclusive merchandise uses the verified
destination gross after correcting the store-base tax. Embedded tax stays in the product
amount for settlement and is recovered when the corresponding units are refunded. Only
separately added shipping tax uses the tax component balance in this mode. Seller
commission uses the adjusted merchandise price and keeps the existing treatment of
seller-funded and platform-funded discounts.

Reproduce the source comparison with `scripts/reference/woocommerce-11.3.2-coupon-rounding.sh`. It downloads the tagged discount class, number utility, rounding constants, and precision helpers into a temporary directory, then runs those WooCommerce methods in PHP 8.3 with minimal WordPress hook stubs. The fixtures cover a three-cent half-down tie, four one-cent lines, a multi-unit line, percentage and fixed-product item limits, sequential percentage calculation, and fixed-cart remainder allocation. The matching checkout acceptance cases are in [`tests/coupon-checkout.test.ts`](../packages/core/tests/coupon-checkout.test.ts).

### Shipping zones and methods

Hosts can load saved shipping zones with `loadShippingZones()` and select the first matching zone with `resolveShippingZone({ zones, destination })`. Staff configure country, region, or continent locations plus optional postcode rules in the private `shipping_zone` collection. Continent membership follows WooCommerce 11.3.2's pinned country mapping. Saved private settings are active regardless of editorial publication state; deleted records are ignored. Supported postcode forms are exact values, trailing `*` prefixes, and `...` ranges, including the WooCommerce 11.3.1+ US ZIP+4 behavior. Zones are ordered by their configured `order`. Equal-order matches prefer city or district, postcode, region, country, then continent. The CMS ID breaks remaining ties. One zone with no locations acts as the rest-of-world fallback. The resolver requires a valid two-letter destination code and returns only the matched zone ID and name. Core quotes configured fixed flat rates, fixed local-pickup charges, and eligible free-shipping options, then validates the selected method at checkout. The host still chooses and saves the shipping address, and may resolve dynamic rates through its checkout adjustment resolver. Carrier or weight-based rate calculation is not covered by this resolver. The comparison follows the [WooCommerce 11.3.2 zone matcher](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/data-stores/class-wc-shipping-zone-data-store.php#L1662-L1732), [continent mapping](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/i18n/continents.php), [country-to-continent precedence](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/class-wc-countries.php), and [shipping-zone documentation](https://woocommerce.com/document/setting-up-shipping-zones/).

After resolving a zone, a server host can call `loadShippingMethodsForZone(zone.id)` to list that zone's enabled saved methods in configured order. The loader excludes deleted, disabled and other-zone methods, returns the method ID/name/type/order, tax status, and supported server-side rate settings. It ignores editorial publication state because these are private operational settings. Checkout quotes list configured flat rates, local-pickup methods, and eligible free-shipping methods in that same order. A non-zero pickup cost is a fixed cart-wide minor-unit amount with a required supported currency. It must match the shopper cart currency, and checkout revalidates the current saved amount and method revision. The host resolver receives the selected pickup method tax status and must return the same configured pickup amount. Shopper quotes expose only the method name and calculated amount, not private cost settings. Free shipping supports no requirement, a minimum amount, a validated free-shipping coupon, either condition, or both. Minimum rules with a non-zero threshold are omitted unless the trusted host resolver supplies the displayed subtotal, discount tax, and tax-inclusion mode. A mismatched threshold currency, unmet requirement, or invalid method configuration fails closed. `tancommerceSetCheckoutShippingMethod` stores the shopper's selected method ID on the private cart after validating that it is enabled in the destination's matched zone. When a saved destination matches a zone with enabled methods, a quote without an owner-saved selection is incomplete, even if a host resolver proposes a default method, and confirmation fails until the shopper chooses one. A destination change clears the selection. Product shipping classes are staff-managed in the private `shipping_class` collection. A variant may override its product's class, otherwise it inherits the product class. Additional tax classes are staff-managed in the private `tax_class` collection. Their non-negative `order` field sets inherited shipping-tax priority, with lower values considered first and names breaking ties. When the policy inherits from cart items, a standard-class product takes priority; otherwise the first matching additional class in this configured order supplies shipping tax. A cart without taxable items has no inherited shipping tax class. The store-wide shipping policy is a private `store_settings` record with id `shipping-tax-class`, key `shipping_tax_class`, and value `inherit`, `standard`, or `class:<published tax-class slug>`. A missing or deleted setting defaults to `inherit`. If a saved explicit class is later soft-deleted, the starter resolver retains that selection and applies no class-specific shipping rates. The checkout resolver receives the current `shippingTaxClass` policy, and its configuration revision is included in the quote version. A selected shipping method with tax status `none` still requires the host resolver to return zero shipping tax. Product and variant weights are private, validated decimal strings in the store's selected weight unit. A blank variant weight inherits the product weight, while an explicit zero remains zero. The store unit is saved as a private `store_settings` document with id `weight-unit`, key `weight_unit`, and value `kg`, `g`, `lbs`, or `oz`. Stores without this setting default to `lbs`, matching the WooCommerce 11.3.2 US-locale fallback. TanCommerce does not convert existing product values when the store unit changes, and a unit change invalidates the reviewed quote. This uses strings because TanStack CMS currently defaults an optional number field to zero, which cannot distinguish an inherited blank from an explicit zero.

Core applies configured fixed flat-rate class costs once per distinct class or uses the largest present class cost per order, plus the base cost. A separate no-class cost applies once when the cart has unassigned shippable products. Base, class, and no-class rates accept bounded arithmetic with `[qty]`, `[cost]`, `[weight min="…" max="…"]`, and `[fee percent="…" min_fee="…" max_fee="…"]`. The base `[weight]` is the aggregate weight of shippable cart lines. A shipping-class formula sees only the weight in that class. Products without a weight contribute zero, digital products do not contribute, and negative legacy weights are clamped to zero. Limits require non-negative dot-decimal values with `min <= max`. TanCommerce rejects unknown or malformed weight attributes, while WooCommerce ignores unknown weight attributes.

Formula literals and fee attributes accept period and comma decimal separators, while thousands-grouped values are rejected. Formula amounts use store currency units and are converted to minor units for the checkout quote. `[qty]` and `[cost]` use shippable products only, with line costs reduced by coupon allocations. A host-applied discount without per-line allocations makes `[cost]` and `[fee]` rates unavailable for that quote. Expressions use a bounded arithmetic evaluator. Invalid, overflowing, negative, or unsupported results fail closed. Quote options and confirmation use current server-owned assignments and method settings. The trusted checkout adjustment resolver receives server-derived `shippingClassId`, per-item `weight`, and `weightUnit` values for shippable products. Weight values are excluded from shopper cart and quote responses. Weight changes invalidate the reviewed quote. Missing class records and invalid rates fail closed. Flat-rate costs above zero require an explicit supported currency because TanCommerce does not convert currencies. Free methods are checked against their configured conditions during discovery and again after shopper selection. The behavior follows the [WooCommerce 11.3.2 free-shipping method](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/shipping/free-shipping/class-wc-shipping-free-shipping.php) and its [free-shipping coupon flag](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/class-wc-coupon.php); the matching public setup guidance is [WooCommerce free shipping](https://woocommerce.com/document/free-shipping/). Pickup uses only a fixed cart-wide amount. Pickup formulas, a pickup-location or schedule chooser, and a pickup-specific admin screen are not implemented. WooCommerce applies store-base taxes to local pickup by default, regardless of the shopper address. TanCommerce leaves tax destination selection to the host, which must supply the store-address basis to match that default. See the WooCommerce [local pickup guide](https://woocommerce.com/document/local-pickup/) and pinned [11.3.2 method source](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/shipping/local-pickup/class-wc-shipping-local-pickup.php). Carrier and dynamic weight rates require host calculation. The `type: "weight"` shipping method remains host-resolved.

The `lbs` fallback and four supported units follow the [WooCommerce 11.3.2 measurement-setting source](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/admin/settings/class-wc-settings-products.php#L71-L78) and its [US locale defaults](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/i18n/locale-info.php#L3709-L3719). The comparison also follows the [WooCommerce 11.3.2 weight-placeholder implementation](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/src/Internal/Shipping/FlatRate/WeightPlaceholder.php) and its [executable reference tests](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/tests/php/src/Internal/Shipping/FlatRate/WeightPlaceholderTest.php). WooCommerce documents [flat-rate weight formulas](https://woocommerce.com/document/flat-rate-shipping/), [store measurement settings](https://woocommerce.com/document/configuring-woocommerce-settings/products/), and [variation weight inheritance](https://woocommerce.com/document/variable-product/). Shipping classes are documented in the [WooCommerce shipping-class guide](https://woocommerce.com/document/product-shipping-classes/); formula placeholders and fee bounds are described in the [flat-rate guide](https://woocommerce.com/document/flat-rate-shipping/), with evaluation and class-cost behavior in the [WooCommerce 11.3.2 flat-rate source](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/shipping/flat-rate/class-wc-shipping-flat-rate.php#L1046-L1200) and [shipping calculation source](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/shipping/flat-rate/class-wc-shipping-flat-rate.php#L1225-L1329). Carrier quotes and package splitting remain incomplete. Configured shipping tax rates use the store’s explicit class or WooCommerce-style inherited class policy; representative merchant-host verification remains outstanding. Shipping methods have a staff-only non-negative `order` field; ties sort by CMS ID. WooCommerce loads enabled methods for a matched zone ([11.3.2 source](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/class-wc-shipping.php#L1412-L1420)), backed by per-zone enabled-method and method-order records ([data-store source](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/data-stores/class-wc-shipping-zone-data-store.php#L1493-L1520); [shipping-zone guide](https://woocommerce.com/document/setting-up-shipping-zones/)).

### Tax calculation

Checkout tax exemption is a server-derived input. Set `taxExempt: true` only after the host has
verified the current shopper and its own exemption policy. The helper then suppresses product and
shipping tax. For tax-inclusive taxable lines it removes the matching base-location tax first, so
the shopper pays the base net amount. A taxable inclusive cart requires `baseDestination` for this
calculation. A missing exemption callback should be treated as an ordinary taxable checkout. The
starter's `createCmsCheckoutTaxResolver` supports an optional `resolveTaxExempt(input, storage)`
callback, rejects a non-boolean result, and includes the decision in the private quote revision. The
host remains responsible for shopper identity, exemption eligibility and evidence. This follows
WooCommerce 11.3.2's [cart totals behavior](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/class-wc-cart-totals.php#L2234-L2244)
and [inclusive-price adjustment](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/class-wc-cart-totals.php#L2757-L2801). TanStack CMS treats store customers as host-app actors with separate sessions from CMS staff, as documented in its pinned [actor model](https://github.com/TanStack/cms/blob/41e86d5baadbfb75f15354a5ce45a790b9bb54e6/docs/architecture/actors.md).

`calculateCheckoutTax` composes server-derived line tax profiles, coupon per-line discounts, published tax-rate candidates, a host-selected destination, and shipping tax policy. The checkout resolver receives `coupons` in cart application order and also receives `coupon` when exactly one coupon is applied, preserving the previous single-coupon shape. For multiple coupons, aggregate their discounts and per-line allocations before passing them as the helper's `coupon` input. The starter's `createCmsCheckoutTaxResolver` performs this aggregation and applies the private `tax_round_at_subtotal` setting. Custom `resolveAdjustments` callbacks can set `rounding: "line"` or `rounding: "subtotal"` explicitly. Subtotal mode rounds the combined checkout tax to currency minor units and assigns residual minor units by largest fractional remainder, with stable line/rate input order for ties. The integer allocation is preserved in the quote and paid-order snapshot. WooCommerce can retain fractional minor-unit amounts on individual lines when subtotal rounding is enabled, so TanCommerce's per-line allocation is an integer reconciliation for checkout and order totals. Inside a custom `resolveAdjustments`, pass the server-derived `items` and aggregate coupon to the helper, load candidates with `loadPublishedTaxRateCandidates`, and load classes with `loadTaxClassRegistry`. Pass the registry's `active` slugs as `taxClassSlugs` and its `removed` slugs as `removedTaxClassSlugs`. This allows saved products and explicit shipping settings that still reference a soft-deleted class to continue with no rates for that class. The legacy `loadPublishedTaxClassSlugs` helper returns only active classes. Use the provided `shippingTaxClass` setting for shipping tax. The host supplies the destination, rate candidates, and product `priceBasis`. Use `priceBasis: "exclusive"` when stored product prices exclude tax. Use `priceBasis: "inclusive"` when stored product prices already include the configured product tax. Coupon allocations reduce the entered product amount before tax is calculated or extracted. Shipping amounts remain tax-exclusive in this helper, matching WooCommerce's default shipping-price behavior. The shipping tax policy accepts no shipping tax, a selected class, or inheritance from cart item classes. A saved method's staff-only `taxStatus` defaults to `taxable` for legacy records and is passed to the resolver as `shippingMethodTaxStatus` for an owner-selected method. The host must use `mode: "none"` when that status is `none`. Core rejects shipping tax breakdowns with nonzero tax for a method set to `none`; when total tax is positive and no breakdown is supplied, it fails closed because the shipping allocation cannot be verified. When a breakdown charges nonzero shipping tax, core requires an applicable class to exist and match the class resolved from the private store policy and server-derived cart items. The status is omitted from shopper method options. Return the helper result's `taxAmount` as the adjustment tax and the full result as `taxBreakdown`. Core verifies line identities, price allocations, rate totals, basis-specific amounts, and aggregate tax against the server-priced cart. For inclusive product prices, the quote does not add product tax a second time. The accepted detail remains in the quote and paid order pricing snapshot. `calculateLineTax`, `calculateRegularLineTax`, and `calculateSingleRateTax` remain available for direct rate arithmetic.

For a host-managed delivery offer, keep the selected service and rate record on the server. In `resolveAdjustments`, verify that the offer still covers the current destination, shippable items, selected method and currency. Return the eligible shipping amount in minor units and set `adjustmentVersion` to an opaque revision of the validated offer, including its service and terms. Keep the revision stable while the offer remains valid. Changing it requires a fresh review even when the amount stays the same. Return `null` when the offer has expired or cannot be validated. Set a deadline on any upstream carrier call, and keep carrier credentials and rate identifiers out of shopper responses. The existing configured zone and method checks still apply. The host owns carrier rate discovery and integration.

Additional fee lines are resolved by the server-side `resolveAdjustments` callback. Each fee has a unique ID, a shopper-visible name, a nonnegative tax-exclusive amount, taxability and class, rate allocations, and reconciled tax and gross totals. The callback's `tax` value includes item, shipping, and fee tax. When `taxBreakdown` is supplied, its aggregate tax must match that combined total. TanCommerce binds fee lines to the quote version, includes them in the payable amount, displays them in the starter checkout, and preserves them in the paid order pricing snapshot. Confirmation accepts no client fee values. This bounded contract follows WooCommerce 11.3.2's [fee calculation and tax handling](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/class-wc-cart-totals.php#L2481-L2573). Negative fees and marketplace fee allocation are explicitly unsupported. Fee-specific partial refunds are not represented by this pricing snapshot slice.

The saved method status follows the WooCommerce 11.3.2 flat-rate [Tax Status setting](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/shipping/flat-rate/includes/settings-flat-rate.php#L31-L38) and its [flat-rate guide](https://woocommerce.com/document/flat-rate-shipping/). The store policy follows the [WooCommerce 11.3.2 tax setting](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/admin/settings/views/settings-tax.php#L60-L64), the tagged [shipping-class resolution](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/class-wc-tax.php#L584-L630), and the public [tax setup guide](https://woocommerce.com/document/setting-up-taxes-in-woocommerce/). The tagged runtime orders additional classes by name, while the public guide describes a configurable list priority. TanCommerce's explicit `tax_class.order` field follows that documented ordering control and provides a stable staff-managed priority. This is an extension to the pinned implementation detail. TanStack CMS renders these settings from its native collection and field definitions, following the [collections and fields API](https://github.com/TanStack/cms/blob/main/docs/schema/collections-and-fields.md); no separate admin screen is added.

### Tax-rate CSV import and export

When the TanCommerce definition includes the private `tax_rate` collection, the core runtime exposes `tancommercePreviewTaxRateCsv`, `tancommerceImportTaxRateCsv`, and `tancommerceExportTaxRates`. The starter provides these actions at `/admin/tax-rates` inside TanStack CMS's `AdminShell`. Preview and import require a human CMS staff session with publish permission. Export requires read permission. CMS operation access is checked on every request, and imports reject agent and API-key scoped sessions.

Preview validates the entire file before import. Import writes all accepted rows as published, staff-only CMS tax-rate records in one atomic transaction and leaves existing records unchanged. A storage or revision conflict rolls back the whole import. Export includes published, non-deleted rates only. WooCommerce's ten CSV fields and their order follow its [11.3.2 tax-rate importer](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/admin/importers/class-wc-tax-rate-importer.php#L127-L180), [tagged exporter](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/client/legacy/js/admin/settings-views-html-settings-tax.js#L356-L405), and official [tax setup guide](https://woocommerce.com/document/setting-up-taxes-in-woocommerce/). CSV output uses quoted-field escaping and preserves the documented semicolon-separated postcode and city values.

The supported import is English-header CSV with the ten WooCommerce columns in their documented order. Files are capped at 1 MiB and 5,000 data rows. Rates use TanCommerce's whole-basis-point `rateBps` storage, so values with more than two decimal places in the percentage field are reported as unsupported. Repeated imports create additional rate records. Tax-rate row IDs, localized header labels, automatic tax services, jurisdiction registration rules, and other WooCommerce tax behavior are outside this CSV operation. Existing tax-rate and tax-class CMS collections remain the source of truth for checkout calculations.

This checkout slice retains the line and rate breakdown for quote and paid-order inspection, but tax refund allocation and reporting are not implemented. Inclusive product tax with marketplace allocation remains unsupported, including exempt inclusive prices, until seller allocation accounts for the adjusted line amount. The starter fails closed for coupons combined with tax-exempt inclusive prices because coupon allocations are currently calculated before the host exemption adjustment. Exemption eligibility, document review, VAT-ID verification, customer-specific catalog/cart display, the WooCommerce filter that preserves the same inclusive price outside the base location, jurisdictional registration rules, automatic address selection, tax rounding settings by currency, automatic tax services, and non-default inclusive shipping costs remain unsupported or host-owned. Use only rates, destinations and exemption decisions selected by trusted server policy. This arithmetic support does not establish jurisdictional or legal tax correctness.

## Optional packages

- [`@tancommerce/create`](https://github.com/TanCommerce/tancommerce/tree/main/packages/create) scaffolds a catalog storefront or checkout example.
- [`@tancommerce/min-max-quantity`](https://github.com/TanCommerce/tancommerce/tree/main/packages/min-max-quantity) adds optional product and variant quantity rules. Install compatible 0.x versions of the core and extension.
- [Paystack](https://github.com/TanCommerce/tancommerce/tree/main/packages/paystack) and [Flutterwave](https://github.com/TanCommerce/tancommerce/tree/main/packages/flutterwave) adapters have provider-specific configuration and verification requirements. See their guides before enabling them.

TanCommerce owns commerce rules and server-side checkout behavior. The host owns authentication, storage provisioning, route placement, and deployment. For CMS-native integration examples, see the [TanStack CMS ecommerce starter](https://github.com/TanStack/cms/tree/main/starters/ecommerce-storefront) and [CMS architecture seams](https://github.com/TanStack/cms/blob/main/docs/architecture/seams.md).

## Versions and releases

Install `tancommerce@latest` and compatible `@tancommerce/*@latest` extensions. Check each provider guide for supported capabilities, required host configuration, and account-specific verification.

See the [changelog](https://github.com/TanCommerce/tancommerce/blob/main/packages/core/CHANGELOG.md) for release-specific capabilities and migration notes. The [repository](https://github.com/TanCommerce/tancommerce) contains source, examples, and issue tracking.

For detailed workspace API and marketplace guidance, see the [commerce reference](https://github.com/TanCommerce/tancommerce/blob/main/docs/commerce-reference.md). Check release notes before relying on workspace behavior in a published package.

### Order withdrawal intake

For a single-store checkout, pass `orderWithdrawal` to `tancommerce` with the
storefront `origin`, `merchantEmails`, a durable `admit({ request, email })`
rate limiter, and `authorizeReview({ request, session, transaction, action })`
to recheck store-wide staff access. The starter accepts the same option in
`createStorefrontCms`. Configure a server-side mail adapter and link
`/withdraw-order` from the storefront when enabled. Staff can review requests
at `/admin/order-withdrawals`. Marketplace checkout is unsupported for this
flow. See [the scope and acceptance evidence](./woocommerce-parity/m06-order-withdrawal.md).

### Catalog attribute counts

Import `readCatalogAttributeCounts` from `tancommerce/catalog` to obtain published attribute values with distinct public product counts. Pass the same search, category, tag, attribute and browse filters used for the catalog. Each attribute's counts omit its own selection and retain the other selections. Unknown or unpublished selected values return no facets. Zero-count values are included. See [the reference and limitations](./woocommerce-parity/m02-catalog-attribute-counts.md).

## Marketplace seller applications

Set `marketplaceSellerApplications` with the marketplace ID, HTTPS storefront origin,
`resolveApplicant`, and `authorizeStaff`. The host resolves the applicant's stable seller
subject and verified email from the current account. The public form only submits the
seller name and description. One account can submit one application per marketplace.
Repeating an identical submission returns the existing application.

The host uses `tancommerceSubmitSellerApplication` and `tancommerceGetSellerApplication`
for applicant access. Staff use `tancommerceListSellerApplications` to filter by status and
`tancommerceDecideSellerApplication` with the displayed revision to approve or decline a
pending submission. Admission and review require a host grant. Applicants see their own
status, while authorized staff can see the verified contact details for that marketplace.
Decision records are private and include the deciding staff account and time.

Set `marketplaceOnboarding.requireApprovedSellerApplication` to require approval before
the provider onboarding challenge can begin or complete. The host's existing onboarding
authorization still binds the seller account and payout scope. An approval allows that
authorized onboarding flow to proceed.

Set `marketplaceSellerApplications.emailNotifications` to send the applicant a receipt and
the staff decision through the configured mail adapter. The link defaults to
`/seller/apply`. Set `emailNotifications.statusUrl` for a custom page on the same storefront
origin. The link leads to the authenticated application view. The application save and
notification job commit together. Configure the CMS event dispatcher and use a mail
adapter that honors `idempotencyKey` on retries.

Set `marketplaceSellerApplications.payoutCountries` to the two-letter country
codes supported by the host's payout setup. When supplied, the starter shows a
required country selector and the submit operation validates the selection.
The selected country and optional HTTP(S) website appear in the staff review
queue. Provider onboarding still checks payout eligibility independently.

For provider-backed discovery, set `resolvePayoutCountries` to read the
active payout account's supported country codes. When both options are set,
the application uses the intersection with the host list. An empty result
closes intake. Provider errors also stop new submissions until discovery
recovers. The resolver runs when a verified applicant opens the form and
again before a new submission is saved. Hosts can cache provider reads with
an account-scoped key and a bounded TTL.

Stripe hosts can use `listStripeSellerPayoutCountries` from
`tancommerce/payment-provider` in the resolver. Pass the server-side key for
the active integration and the payout countries confirmed for that platform.
The helper intersects that policy with Stripe's
[Country Specs](https://docs.stripe.com/api/country_specs/list). Country Specs
describes countries where Stripe supports accounts. Platform-specific payout
permissions still come from the host's policy and provider onboarding.

Paystack hosts can call `listPaystackSellerPayoutCountries` from
`@tancommerce/paystack` inside the same resolver with the active account's
server-side API key. It reads the account balance, uses a recognized local
currency to identify the payout country, and ignores shared currencies such
as USD. An unknown or ambiguous balance closes new intake. This read does
not establish individual subaccount eligibility.

With `requireApprovedSellerApplication` enabled, onboarding passes the
approved application's payout country to the host verifier when recorded.
The provider evidence must confirm the same country before associating
the account. Older applications without a recorded country still use the
existing provider verification rules.
