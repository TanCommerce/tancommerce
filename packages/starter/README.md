# `@tancommerce/starter`

Local TanStack Start reference app for the TanCommerce catalog and platform-owned Stripe checkout. It installs `tancommerce` with the upstream CMS admin and PGlite storage.

This is one reference composition, not a required host architecture. TanCommerce
provides `tancommerce/definition` for CMS build-time definitions and `tancommerce`
for server runtime registration. A host keeps ownership of its staff auth,
shopper/guest identity, storage, routes, deployment, and secrets; choose and
configure those through TanStack CMS public APIs. See the [core composition
guide](../../docs/core-usage-reference.md#add-tancommerce-to-an-existing-cms-app) for the definition/runtime split. The
published catalog install does not configure checkout; follow the checkout
prerequisites below before enabling money movement.

## Run locally

From the workspace root, run with Node 22.18+, Vite+, Git, and pnpm.

```bash
vp run cms:prepare
vp install
vp run --filter tancommerce build
vp run --filter @tancommerce/starter seed:demo  # optional
vp run --filter @tancommerce/starter dev
```

With seed data, open `/` to see the Stoneware Mug with an in-stock variant and an out-of-stock variant. Under `/admin/content`, open **Product Variants** and change the price of `DEMO-MUG-SAND` from `2400` to `2900` cents. Keep **Published** checked, click **Publish changes**, and reload the storefront to see the new price.

For a scheduled sale, enable **Enable sale price**, enter a lower amount in **Sale price (minor units)**, and optionally set **Sale starts on** and **Sale ends on**. Enter only the amount digits, without a currency symbol. Those dates use the store time zone. Add a private **Store Settings** record with id `time-zone`, key `time_zone`, and an IANA zone such as `Africa/Lagos` if the default UTC calendar is not the store's calendar. On the storefront and grouped-product list, an active sale shows the regular amount and sale amount. Cart and checkout prices are recalculated from current server-side catalog data, so a sale that starts or ends while an item is in the cart appears as a quote price change.

To offer checkout in another currency, add a fixed amount in **Additional currency prices** on each eligible variant. Checkout offers currencies available for all items in the cart. Changing the currency refreshes prices, taxes, and shipping rates. Shoppers with a shipping address choose an available shipping method again before payment.

With TanCommerce 0.1.0 and the current workspace, new demo variants are seeded with inventory tracking disabled; the slate mug is marked out of stock. Existing catalog records are preserved by the seed script and can be updated in the CMS admin. These settings are included in the stable 0.x release.

Add a product image using the **Product image** field in the CMS. Published images appear on the storefront; products without an image show a placeholder. The demo seed includes a locally bundled mug image for new demo records and does not overwrite existing products.

For an empty catalog, use **Products** to create and publish a product, then **Product Variants** to link a published variant with a SKU, price, and inventory count. The demo seed preserves existing records when rerun. Stop the dev server before re-running it so the seed can open the local database.

## Catalog features

With a TanCommerce version that supports categories, staff can publish product categories, assign products, and shoppers can combine a category (including published descendants) with search. With the catalog browsing API, the checkout starter offers WooCommerce-style default menu ordering, explicit name, price, and average-rating ordering, and pages of 12 products. Staff control the default order with the private **Catalog order** field in the native CMS product editor. Lower values appear first and equal values sort by title. Catalog cards and product detail pages show the average and count of approved reviews when present, with an accessible rating label. Checkout-enabled product detail pages list approved, published review titles and text with a verified-buyer badge where present, plus previous/next navigation for ten reviews per page. Shoppers can submit review text and an optional title from the product page. Store-wide review settings can disable star ratings, require a 1–5 rating, or make the rating optional; unrated reviews do not affect product rating summaries. By default, submissions require the host-resolved owner of an eligible paid or no-payment-required order; staff may turn off that verified-purchase requirement. All new submissions remain private and pending until staff approve and publish them in the native CMS review collection. The form reports ineligible purchases and never grants publication. Older core versions without the product review list API continue to show rating summaries and omit the review list and submission form. Staff can turn reviews off store-wide from **Review settings** in the admin navigation. The starter saves the private Store Settings record `product-reviews-enabled` (`product_reviews_enabled` stores the review, verified-owner, star-rating-enabled, and rating-required policies) through a staff-authorized, revision-checked core operation. Product-level availability uses **Enable reviews** in the native TanStack CMS product editor. Missing settings preserve the enabled default. Disabled reviews hide the product rating, list, and submission form, and server-side submission is rejected. The custom screen manages the private store policy because the CMS collection intentionally disallows publishing private settings records. Staff can set whether review submissions require a verified purchase and whether approved purchasers receive a public verified-owner label. Unverified submissions remain shopper-scoped and pending until staff approval. Review replies and review notifications are not provided. The cart retains the full public catalog for product labels. Price ordering uses active variant prices, grouped child variants, and optional external display prices. It requires one currency in the filtered results, puts products without a displayable price last, and uses the CMS document ID to break ties. Unknown or unpublished categories return no products. When an installed core version lacks menu ordering, default browsing falls back to title ordering; an explicit unsupported order or page request offers a reset. The catalog-only starter remains on its published catalog API. Category authoring does not yet prevent cycles; popularity, latest, relevance, drag-and-drop catalog ordering, and indexed browsing remain outstanding. The current workspace reads the public catalog in full, including an additional catalog read for browsing; offset pages can shift as products change.

With catalog filter contract version 2, shoppers can select in-stock, out-of-stock, and on-backorder availability states together. Selecting both in-stock and on-backorder includes products with a purchasable stock or backorder variant. TanCommerce 0.4.x packages retain the legacy single Available/Unavailable control; a starter URL containing version 2 statuses is shown as unavailable when its installed core does not support the newer filter contract.

With the workspace tag API, staff can publish product tags and shoppers can combine one tag with category, search, ordering and pagination. Unknown or unpublished tags return no products. Older core packages remain usable without a tag filter; if a URL requests an unsupported tag, the starter shows a resettable unavailable state instead of ignoring the filter. A compatible core and starter release, representative-host verification and indexed filtering remain outstanding.

With the workspace external-product API, staff can publish an item that links to an HTTP(S) seller destination instead of accepting local payment. The catalog and product detail show the validated outbound action and optional informational price; invalid legacy destinations show an unavailable state. Older core packages remain usable but cannot display this new action. A compatible release and production-host verification remain outstanding.

With a workspace core that supports grouped products, staff can choose **Grouped** and order simple child products in the CMS relation field. The storefront shows only published eligible children in that order, with each child's own variants and server-priced cart action. The parent has no purchase action, and a group with no eligible children explains that none are available. Removing and reselecting a child is the supported reordering workflow until a CMS drag-to-reorder control is verified. A compatible core/starter release and production-host verification remain outstanding.

With a workspace core that supports catalog visibility, staff can choose Shop and search, Shop only, Search only, or Direct link only in the native product collection editor. Shop browsing and non-empty search use the corresponding published modes. A hidden published product remains available by direct product URL, while an unpublished product remains inaccessible. Password-protected and private WordPress product visibility are not supported.

The **Stock display** admin page controls whether out-of-stock products appear in shop, category, tag, and search results, and whether tracked quantities are always shown, shown only at or below the low-stock threshold, or never shown. Hidden products remain available by direct product URL. When the stock-alert option is enabled, those direct pages still include the back-in-stock form. The core README documents the settings defaults, privacy boundary, source comparison, and unsupported variable-product visibility behavior.

The **Stock alerts** admin page configures private low-stock and out-of-stock email alerts, thresholds, and shared recipients. Product and variant editors can enable a low-stock amount override, which takes precedence over the store-wide alert amount. Alerts are queued when tracked inventory crosses the effective threshold. Tracked variants at or below the out-of-stock threshold are unavailable in the catalog, cart, and checkout. Email delivery remains separately opt-in, and untracked variants use their explicit stock status. A host mail adapter is required for delivery. Backorder notifications, manually assigned or untracked stock-status alerts, provider inbox delivery, and released-package behavior remain unsupported.

The **Email identity** admin page configures sender and reply addresses and independently enables or disables customer payment-confirmation, completed-order, customer-note, recorded-refund, backorder, and manually requested order-details emails. All are enabled by default. Staff can edit the subject and append plain-text content for those six events. The order-details message is available only for confirmed paid orders and does not include an unpaid invoice payment link. The only template placeholder is `{order_number}`. A no-send preview shows synthetic sample content at desktop and mobile widths. Disabling customer-note email still saves the note to order history. Disabling a queued backorder email records a terminal disabled delivery outcome. The host supplies and authorizes the mail adapter. Other WooCommerce order and account email types, rendered provider-specific templates, actual-order preview, external delivery, and released-package verification remain outstanding.

The **Stock hold** admin page sets the positive whole-number duration for new confirmed unpaid checkouts, defaulting to 60 minutes. Existing reservations keep their recorded expiry. Zero-minute or disabled holds are unsupported because TanCommerce must reserve managed inventory to prevent concurrent overselling. Stripe Checkout session expiry and other providers' payment windows remain separate, and a verified late payment follows the checkout fulfillment-exception flow.

### Stock notifications

Out-of-stock variant pages show the stock-alert form when the host configures both `mailAdapter` and `stockNotifications.admit` on `createStorefrontCms`. The admission callback is host-owned and should apply durable abuse limits using the request and store/variant scope. TanCommerce passes it a digest of the normalized email rather than the address. A sign-up email contains separate confirmation and unsubscribe actions. The action page waits for a shopper button press, avoiding changes caused by automated email-link scanners. Use the workspace core's [stock-notification runtime configuration](../../docs/core-usage-reference.md#back-in-stock-notifications) as the source of current behavior and unsupported cases. Hiding out-of-stock products removes them from catalog browsing while preserving their direct product pages. The starter does not include the WooCommerce notification dashboard, CSV export, per-product settings, or tenant-specific product catalogs.

## Staff access and recovery

The starter uses local demo staff auth in development. Provide real staff authentication before hosting it for editors. CMS admins can open **Checkout recovery** in the admin to review recorded payment events and retry failed settlement or stock allocation.

The host can pass `authorizeCheckoutRecovery` and CMS `roles` to `createStorefrontCms` to
grant recovery access to other staff. The pinned CMS admin navigation filters plugin links by
`content.read`, so granted staff without that permission can open `/admin/checkout-recovery`
directly. The recovery screen renders for that staff member without granting access to other CMS
content.

Staff with `content.read` can open **Orders** at `/admin/orders` in the single-store starter. The
screen uses the CMS `AdminShell`, theme tokens, and storage query API. Order collections remain
private to generic CMS reads. The starter's server adapter lists orders only for authorized CMS
staff and rechecks the grant inside each order read transaction. Staff with `content.publish` can
mark a paid, stock-ready single-store order fulfilled. The server rechecks payment state and the
host order grant in the same storage transaction. Unpaid, refunded, unresolved, and marketplace
orders cannot use this action. Multi-tenant hosts must pass an `orderAdministration` option to
`createStorefrontCms` whose list callback filters IDs by tenant and whose authorization callback
rechecks that tenant grant in the supplied transaction. The overview omits customer email and
provider identifiers. Authorized detail includes the customer email and line items.

Staff with `content.read` can open **Payment exceptions** at `/admin/payment-exceptions` to review
paid orders whose inventory could not be fulfilled. The screen uses the existing private payment
exception operations and CMS `AdminShell`; it shows only exceptions for orders returned by the
host's authorized-order callback. Acknowledgement requires `content.publish`, records the staff
actor, and does not resolve the exception. Recovery resolves it only after fulfillment succeeds.
The single-store starter connects this list and per-order authorization to its order adapter.
Multi-tenant hosts must pass a `paymentException` option whose list callback returns only IDs in the
current tenant and whose authorization callback rechecks the order grant for reads, lists, and
acknowledgements. Provider notifications are shown as recorded state; this screen does not prove
delivery or funds movement.

Staff with `content.publish` can request or reconcile a partial or full Stripe refund for an
eligible single-store Stripe order. The starter forwards the host's `orderRefunds.authorize`
callback and rechecks the order grant in the refund transaction. An uncertain Stripe request keeps
the same request ID, amount, component selection, and reason in this browser tab's session storage
so staff can retry after a refresh. Staff can select the remaining quantity of an item, shipping,
or a fee; the server derives the amount and tax breakdown from the saved checkout quote. Before an
order's first itemized refund, the form also supports a custom order-level amount; after an
itemized refund, later refunds must select remaining components. The starter lets staff record a
refund already completed through an offline payment channel; this only records the staff
observation and does not move money. Marketplace, unsupported, and unpaid orders do not get the
single-store refund form. Selected items refund their full remaining quantity; custom partial
quantities remain unsupported. Staff may also choose to restore inventory for selected items whose
stock was reduced at checkout. Refund confirmation is kept even if inventory cannot be restored;
the same saved request can be retried after the inventory issue is resolved. A hosted merchant
account and provider-backed checkout have not been verified by the starter's local tests.

The order detail displays internal staff notes and customer-visible notes in separate sections.
Staff with `content.publish` can add either kind. Internal notes remain private. A customer-visible
note is shown to the authorized shopper in the order detail and queues an email to the address
recorded on that order. Configure a server-side adapter with the `mailAdapter` option to
`createStorefrontCms`. Without an adapter or a valid stored order email, the operation returns an
explicit unsupported response and does not save the note. The admin reports that notification was
queued, not delivered. CMS retries failed delivery up to 10 attempts before dead-lettering it.
Adapters receive a stable idempotency key, though duplicate sends remain possible when an adapter
does not support that key and a worker crashes after the provider accepts the email. Hosts using
manual CMS event dispatch must run the dispatcher and monitor dead letters. This follows TanStack
CMS's [staff and customer actor boundary](https://github.com/TanStack/cms/blob/41e86d5baadbfb75f15354a5ce45a790b9bb54e6/docs/architecture/actors.md)
and [operation registry](https://github.com/TanStack/cms/blob/41e86d5baadbfb75f15354a5ce45a790b9bb54e6/docs/mcp/operations-registry.md).

Signed-in shoppers can open **Your downloads** at `/account/downloads` to browse eligible
downloads grouped by order. The view uses the same private grant check and delivery route as
order details. Guests can still use the per-order links in their checkout session.

Shoppers can open **Your orders** at `/account/orders`. The page lists and inspects only orders
linked to the active host-resolved shopper identity, and its response omits customer email and
payment-provider identifiers. By default, the reference starter uses a signed guest cookie, so its
order view is limited to that browser session. A host can pass `resolveShopperOwner` to
`createStorefrontCms` to map its authenticated shopper session to a stable, opaque owner string.
That owner takes precedence over the guest cookie for checkout, order history, and private
downloads; returning `null` keeps guest checkout available. Resolver failures stop the protected
request instead of silently switching to a guest owner. The resolver must use the same owner for
the same shopper across sessions and must not return an email address or a staff identity. Login,
account recovery, profile edits and email remain host-owned. To let signed-in shoppers manage their
billing and shipping addresses at `/account/addresses`, pass a `shopperAddresses` adapter to
`createStorefrontCms`. Its `read` and `save` callbacks receive the request and the owner resolved by
TanCommerce. The host stores the address records and must isolate every read and write by that owner.
Core exposes only the validated public address fields, rejects guest writes and never accepts an
owner from the form. Passing `null` clears one address. With no adapter the starter explains that
address storage is not configured. Guest checkout and guest email recovery remain separate flows.

For orders with downloadable products, the detail view lists the authorized file name, expiry, and
use count. `GET /api/downloads/:grantId` checks the host-resolved account identity or signed guest
session and core grant, resolves the file through the TanStack CMS media adapter, and consumes a use only after private bytes are
available. Missing files and unauthorized or expired grants return the same not-found response.
Storage errors and a media adapter that exposes a public URL fail closed with a service error.
Concurrent requests compete for the same remaining use, so only one can consume a limited grant.
Authorized staff can upload private files from the CMS product and variant editors. Uploads use the
host's CMS media adapter, save opaque asset IDs in the normal CMS draft, and fail closed when the
adapter would expose a public URL. Removing a file from a product does not delete stored bytes, so
existing order grants can continue to use them. Marketplace downloads and access after partial
refunds remain unsupported. The delivery route buffers complete files and does not support ranges
or resumable transfers. A representative production host, a released core artifact, and a
published starter have not been verified.

Staff with `content.read` can open **Downloads report** at `/admin/download-report`. It groups
recorded private-file authorizations by the configured store time zone and lists paginated events.
Repeated authorizations are counted separately. An event is committed after the host resolves the
private asset and the grant use is consumed, but it cannot confirm that the browser received a
complete response. Staff can export the complete selected date range to a CSV with explicit date and
time-zone metadata. Exports are limited to 5,000 recorded events per request. Larger exports must be
narrowed and do not use an asynchronous emailed export. Staff can search by a case-insensitive
product-title substring and filter by an exact internal order ID. When both filters are set, an
event must satisfy both. The order ID is TanCommerce's internal ID and is not guaranteed to match a
WooCommerce displayed order number. Product-title search reads current titles for products
referenced by the selected store's events and requires product collection read access. Renamed
products use their current title, and deleted products do not match. Product IDs link to the product
sales report with an exact ID filter, so products with duplicate titles remain distinct. Order IDs
link to the existing order details route. Both links preserve the selected report dates and use the
CMS admin base path. Private file names remain plain text because access to file bytes requires the
existing order grant. The report has no historical backfill, customer or IP filters, WooCommerce
display-number equivalence, configurable All/Any conditions, or asynchronous emailed export.
Reports can sort by date or current product title in either direction.
Product-title ordering uses normalized application string comparison, so database locale collation
can differ. The report includes a daily download-authorization chart and its date-total table. Quiet
dates show zero in the chart. The chart displays up to 366 dates at once. Longer report ranges retain
the date table and show a message to narrow the range before charting.

Staff with **content.read** can open **Refund activity report** at
**/admin/refund-activity-report**. It groups recorded single-store refund ledger entries by the
configured store time zone and keeps currencies separate. The report uses each ledger entry's
creation timestamp. For Stripe, that timestamp can precede the provider's successful refund
observation, so the report cannot establish the actual confirmation or settlement date. Pending,
unknown, and failed provider outcomes are shown as excluded counts. Marketplace refund allocations
are excluded. The operation scans host-authorized order ledgers to find refunds entered after the
original order date, so host or runtime limits can make it unavailable for large histories. This
is not the WooCommerce Revenue report and does not establish WooCommerce refund-date or revenue
parity.

Staff with **content.read** can open the **Product sales report** at
**/admin/product-sales-report**. The report retains variant details, including SKU search and the
existing CSV export, and now offers parent-product totals with units sold, net sales, distinct orders,
and distinct sold variations. Product totals use the current variant-to-product relation and keep
currencies separate. Orders containing multiple variants of one product count once for that product.
Unlinked variants are grouped under an explicit label, while missing product records retain a visible
archived-product row. The CSV remains variant-level. Product totals do not yet include WooCommerce's
category links, stock columns, product comparison, historical catalog labels, or refund-date
attribution. See the [parent-product rollup parity evidence](../../docs/woocommerce-parity/m13-product-sales-parent-rollup.md)
for the versioned comparison, tests, and remaining gaps.

Product sales CSVs download directly when the matching rows fit the current table page size. Larger
multi-page reports use a private background job and email an authenticated download link when the
host opts in with `starterOrderAdministrationWithBackgroundExport`, a fresh staff-session resolver,
`TANCOMMERCE_APP_ORIGIN`, a configured mail adapter, and a CMS scheduler that runs cron handlers.
The standalone starter does not enable that host-specific identity resolver by default; its report
screen explains the missing configuration. Exports above 5,000 rows remain unsupported. See the
[background export parity evidence](../../docs/woocommerce-parity/m13-product-sales-background-export.md)
for the acceptance cases and limitations.

To configure the shared mail adapter for guest recovery and customer order notes, pass it during
CMS initialization from a server-only module:

```ts
import { createStorefrontCms } from "./checkout-server.ts";
import { mailAdapter } from "./mail.server.ts";

export const cms = createStorefrontCms({ dataDir: ".data", mailAdapter });
```

The same adapter can send customer review requests. Set `TANCOMMERCE_SITE_ORIGIN` to the store's
HTTPS origin so the starter can build secure review links. In **Review settings**, staff can enable
requests and choose a delay from 1 to 60 days. Requests are disabled by default and are queued only
for eligible fulfilled, paid single-store orders with a store-scoped checkout record. Older
checkout attempts are skipped because their store cannot be inferred safely. Requests are cancelled
when an order leaves the fulfilled state or loses eligible payment status. Partial refunds and marketplace orders are unsupported because TanCommerce does
not yet retain the per-order-line refund eligibility needed to decide which products can be
reviewed. Manual CMS event dispatch is also unsupported for this feature. A sent message does not
prove inbox delivery, and duplicate sends remain possible if a mail adapter ignores the stable
idempotency key or fails after provider acceptance.

## Enable checkout

Checkout requires writable CMS PostgreSQL storage with atomic transactions and document locking.
The starter uses PGlite when `DATABASE_URL` is unset. For a hosted store, set
`DATABASE_URL` to a PostgreSQL connection string and `DATABASE_URL_UNPOOLED` to a
direct connection for schema migrations. The starter will use the CMS PostgreSQL
adapter. Retain the host's shopper identity resolver and configure CMS staff authentication.

### Payment providers and pricing

By default, this demo app uses platform-owned Stripe checkout. A host can pass server-only
`providerCheckout` routes to `createStorefrontCms`; the checkout then lists only eligible configured
routes for the shopper's confirmed checkout and lets the shopper choose when more than one applies.
The public list contains provider labels and capabilities, never connected account references.

For an existing Stripe Customer, pass `resolveStripeCustomerId({ request, owner })` to
`createStorefrontCms`. Resolve the host-authenticated shopper to a Customer in the account selected
by `STRIPE_SECRET_KEY`, or return `null` when there is no mapping. The callback runs only on the
server and receives TanCommerce's host-resolved owner; the browser cannot supply the Customer ID.
Stripe Checkout may then show saved cards whose redisplay permission is `always`. The starter's
default identity is a signed browser session, so account-based identity and the owner-to-Customer
mapping remain host responsibilities. This does not add a customer sign-in or card-management flow,
and does not enable saved methods for Paystack, Flutterwave, or marketplace checkout.

### Manual offline payment methods

The workspace starter can also demonstrate bank transfer, cheque, and cash on delivery without
configuring Stripe, Paystack, Flutterwave, or another payment provider for those methods. The
checkout offers only methods enabled for the shopper's confirmed server-priced order. Selecting one
sends the checkout ID and method to the core operation. The shopper then sees the saved instructions
and due amount on the owner-scoped order result. Bank account details are returned only for that
shopper's bank-transfer order.

Staff can open **Offline payments** at `/admin/offline-payments` to configure the methods and record
the exact full amount they have actually observed clearing or collected. This screen uses the CMS
`AdminShell`, the host's authenticated staff session, and the public content permissions. The demo
grant uses `content.write` for settings and known-order reads, then `content.publish` for receipt,
cash collection, and the explicit manual-refund outcome. It is an example policy. Replace it with
the host's staff authorization callback before hosting the app. The screen accepts a known order ID
from the host's authorized order surface and does not provide a general order queue.

Methods are disabled until authorized staff save settings. Cash on delivery can be restricted to
configured shipping-method IDs. Virtual-order eligibility is off by default. The core rejects
marketplace checkout for offline methods, and offline refund requests report that manual
reconciliation is required without claiming that funds were returned. A staff record is an
attributed observation from the host workflow. It does not independently verify bank settlement,
cheque clearance, or cash received. Verify actual receipts in a representative host before making a
merchant or parity claim. The workspace starter change is not a released package or deployed-host
verification.

### Shipping, discounts, and tax

Hosts can pass `resolveCheckoutAdjustments` to `createStorefrontCms` for server-owned shipping,
discount, and tax calculation. For example, a resolver can call `calculateCheckoutTax` with the
server-derived items and coupon plus host-selected destination, published rate candidates, and
shipping policy. The starter also exports `createCmsCheckoutTaxResolver` from
`src/checkout-server.ts`. It loads published tax rates and classes from CMS storage and calls
`calculateCheckoutTax`. It reads the private store tax settings by default. Configure an optional
destination callback or price basis callback to override the saved policy, and provide the
server-derived shipping amount callback. The default address basis is the saved shipping location,
and the default price basis is exclusive. It honors `tax_round_at_subtotal` from private Store
Settings, defaulting to per-line rounding. The helper treats shipping costs as exclusive of tax.
Inclusive product tax is not yet supported with marketplace seller allocation.
Core validates and retains the returned breakdown with the quote and paid order. The executable
starter integration example is in `tests/checkout-proxy.test.ts`.

To apply a shopper tax exemption, configure `resolveTaxExempt(input, storage)` on
`createCmsCheckoutTaxResolver`. It must derive a literal boolean from the host-authenticated
shopper and the host's current exemption evidence. A shopper-supplied field is not authoritative.
With no callback the checkout remains taxable. A callback failure or non-boolean result fails
closed. The decision is re-resolved for checkout confirmation and changes invalidate the reviewed
quote. Inclusive taxable prices require the configured shop tax address so the helper can remove
the included base tax. Use the paired resolver below for inclusive tax-exempt coupon pricing.
Customer exemption is host-owned because TanStack CMS treats store
customers as host actors with sessions separate from CMS staff, as described in its pinned
[actor model](https://github.com/TanStack/cms/blob/41e86d5baadbfb75f15354a5ce45a790b9bb54e6/docs/architecture/actors.md).

For coupon checkouts with tax-exempt inclusive prices, use `createCmsCheckoutTaxResolvers` and pass
both callbacks through `resolveCheckoutCouponPricing` and `resolveCheckoutAdjustments`. This pair
removes the matched base tax before coupon eligibility, minimum-spend checks, and allocation. Coupon
application and quote generation both recalculate the trusted basis. Confirmation rejects a changed
tax decision or price basis. Hosts that provide only `resolveAdjustments` receive the explicit
`TAX_EXEMPT_COUPON_PRICING_REQUIRED` failure for this combination.

The resolver runs for checkout quotes and confirmations across configured payment providers. For
an owner-selected method it also receives the method's server-loaded `shippingMethodTaxStatus`
(`taxable` by default for existing method records, or `none`). Use this value when selecting the
shipping policy passed to `calculateCheckoutTax`. Core rejects a nonzero shipping-tax allocation
for a method with status `none`. The status is staff-only and is not included in shopper method
options. The starter's `/admin/tax-rates` page can preview and import or export the WooCommerce
ten-column tax-rate CSV when the checkout definition includes the tax-rate collection. Import and
export require an admin or editor session with the corresponding CMS permission. Imports are
limited to 1 MiB and 5,000 rows, accept the English header order, and create additional records
instead of updating existing ones. Rates with more than two decimal places are unsupported. See
the core package README for the complete format and limitations. The
host owns destination validation and must validate any shopper location before using it. Set
`TANCOMMERCE_CHECKOUT_DESTINATION_INPUT=true` to show the review page's optional shipping-location
form. Set `TANCOMMERCE_CHECKOUT_BILLING_DESTINATION_INPUT=true` to show a separate billing-location
form. A store configured with `tax_calculation_based_on=billing` must enable billing input so checkout
can collect the required tax location. Both forms use private CMS cart operations and refresh the
server-priced quote using country, region, postcode, and city. A ship-to checkout with a confirmed
shipping location can also submit optional street lines when placing the order. The lines are stored
with the private checkout attempt and shown on authorized staff order detail.
The native CMS Store Settings collection also accepts `tax_display_shop` and `tax_display_cart` as
`inclusive` or `exclusive`, `tax_total_display` as `single` or `itemized`, and
`price_display_suffix` as up to 256 characters of literal text. Shop and cart display bases are
independent and default to `prices_include_tax`. The storefront uses the configured tax location,
published product tax profiles, and published tax rates to display a converted catalog price. It
uses the shopper's saved shipping or billing location when available, then the configured shop tax
address. Without a usable location it leaves the entered price unchanged and shows a status message.
Checkout and the cart drawer use the server-owned quote breakdown for converted line and shipping
prices. The payable quote total remains authoritative and is unchanged by display settings. If a
cross-basis conversion cannot be reconciled, the starter hides converted amounts and pauses payment.
That includes quotes without a detailed breakdown and cross-basis coupons that discount shipping.
Tax-inclusive catalog prices use the shop's base tax rate. Destination-based inclusive checkout is
supported only when the selected tax location matches the configured shop tax location. Unknown or
different locations show entered catalog prices with a warning and pause checkout because core
does not yet adjust inclusive base prices for another destination's rate.
Tax-total itemization uses published rate names and includes shipping and fee tax. The literal suffix appears
after catalog, grouped-product, cart-drawer, product-detail, and checkout item prices. Dynamic price
tokens are unsupported. These settings use the CMS's native staff-only collection editor. There is
no separate tax-settings screen.

The checkout page displays nonnegative fee lines supplied by the host's server-side
`resolveAdjustments` callback. The configured tax display basis determines whether each fee is
shown before or after its fee tax. Fee labels render as text. The host remains responsible for fee
eligibility and tax calculation. Marketplace fee allocation and fee-specific partial refunds are
outside this starter checkout path.
When the form is enabled and the saved destination matches a shipping zone, the review page lists
configured flat-rate, local-pickup, and currently eligible free-shipping methods in that zone. The shopper's
method ID is stored in the private cart,
and core checks the current zone, method, currency, configured amount, and method revision before
checkout. A quote with configured methods cannot be confirmed until a method is selected. If a host
provides `resolveCheckoutAdjustments`, it receives the saved `shippingMethodId` and must return that
same ID with the server-derived adjustments. Without a resolver, core calculates configured flat
rates and fixed local-pickup costs directly. The starter generic selector can save a pickup method,
but it does not collect a pickup location or schedule. The starter does not provide shipping-zone or
rate administration, carrier quotes, shipping-class cost formulas, or a dedicated tax-settings screen. Core applies configured fixed shipping-class costs to the quoted
flat rate. Hosts can build richer rate administration and dynamic carrier flows using the CMS
operation and resolver.
When the checkout definition includes coupons, shoppers can apply or remove a server-validated code
on the review page. Compatible coupons stack in the order entered, and each accepted coupon and
discount is listed in the review. Shoppers can remove a single coupon or clear the whole stack. An
individual-use coupon replaces earlier coupons after it validates and blocks later stacking. The
quote and eventual paid order retain every accepted coupon and line allocation. The current scope
supports percent, fixed-product, and fixed-cart discounts with included and excluded
product/category/brand targeting, optional sale-item exclusion, and free-shipping coupons for a
host-selected free method. A host that
uses a minimum requirement must return the displayed subtotal, discount tax, and tax-inclusion mode
from its trusted adjustment resolver so core can recheck the method rule. The starter tax resolver
aggregates the validated coupons before calculating line tax. Custom resolvers receive the ordered
`coupons` array, and should aggregate its allocations before calling `calculateCheckoutTax`. The
demo does not provide a destination-zone or package-rate engine. Marketplace seller discount
allocation is unsupported. Staff can enable `excludeSaleItems` on a coupon in the
native CMS collection. When enabled, any active sale-priced line makes the coupon unavailable for the
cart, and checkout rechecks the current sale schedule. Global and per-shopper usage
limits count active checkout holds and paid uses. Verified cancellation, expiry, and definitive
payment failure release a held use, while refunds do not return a consumed use. Single-store
refunds can record server-derived line, shipping, fee, and tax allocations from the saved checkout
quote and optionally restore selected tracked inventory after the refund is confirmed. The starter's
local UI tests do not establish provider/host acceptance.
Per-shopper limits use the host's stable `ResolveCartOwner` identity, so guest usage is not
aggregated by billing email as WooCommerce can do. Spend limits use the coupon currency and
pre-tax, pre-shipping merchandise subtotal. The CMS field defaults an omitted currency to USD, so
other-currency stores must set it explicitly.

### Marketplace configuration

Stripe Connect marketplace transfers and the opt-in Paystack payment-time split path use their
separate marketplace configuration and workers. Provider choice, account credentials, seller
ownership proof and notification channels must remain server-selected. `createStorefrontCms` accepts
host-owned marketplace policy, seller onboarding/view, fulfillment, refund, recovery, audit access,
Stripe Connect, and payment-exception callbacks as server-only options; each exposed operation still requires its
configured host authorization. Add `marketplace.policyManagement` to the host-owned `marketplace`
option to expose `/admin/marketplace-policy`; configure an explicit initial policy, a grant callback
for each policy/seller action, and a resolver that binds each seller ID to a digest of its
host-verified identity. That page edits policy for future quotes and leaves confirmed allocations
unchanged. The generic seller update operation manages active/restricted status and an optional
commission override, including explicit zero; hosts still supply seller selection and account
onboarding through their verified callbacks. See the provider-specific READMEs and core README for
callback and operation contracts. Flutterwave v4 supports an opt-in single-merchant redirect. Core
also provides an explicitly configured fulfillment-time transfer path for exactly two sellers,
using a durable worker and host callbacks that verify seller-owned recipients, the sender account
and funding, payment, and fulfillment. It never performs checkout splits. The starter does not
configure this path by default, and provider-backed acceptance remains open until the same v4
sandbox account proves seller ownership, payout and recovery. When
`marketplaceSellerView.resolveSellerId` is configured to derive the seller from the authenticated
session, the starter renders `/seller/orders` from the seller-scoped CMS operation; the browser never
submits a seller ID. The resolver is re-run by the core operation, and optional submitted IDs must
match it; order reads still apply the host's per-order grant inside the storage transaction. Seller
onboarding and a broader marketplace staff console remain host-specific, so hosts must compose those
other seller administration surfaces from verified identity and public CMS UI primitives. Hosts can wire read-only credential
probes through `providerConnectionChecks`; each provider requires an explicit staff authorization
callback. Authorized staff can run configured checks at `/admin/payment-providers`. Real-provider
acceptance requires the corresponding sandbox accounts. With `marketplaceRecovery` and its target
discovery/authorization callbacks configured, staff can use `/admin/marketplace-recovery` to review
and retry only in-scope marketplace payment and fulfillment recovery targets.

### Staff and seller screens

The starter uses the public `AdminShell` for staff routes and its storefront shell for seller routes.
The pinned CMS UI package has no marketplace seller-order or recovery-table primitive, so those views
use semantic HTML tables/lists and native links, buttons, and labels. Provider diagnostics, marketplace
recovery, and seller-order screens cover allowed and denied rendering; status messages are textual,
and retry controls are keyboard-focusable with checkout-specific accessible names.

### Provider webhooks

`createStorefrontCms` also accepts server-only `providerWebhooks` for Paystack and Flutterwave.
These mount `POST /api/paystack/webhook` and `POST /api/flutterwave/webhook`; an unconfigured route
returns `503`. Each config must bind the exact provider registry, marketplace/account scope,
environment, signing secret, accepted event types and independent payment verifier. The shared core
handler preserves raw bytes, enforces its body limit, supports host admission control, and only
acknowledges a verified and settled event. Schedule `recoverProviderPaymentEvents` for each scope
to recover deliveries that were unavailable or early. Keep each webhook secret in server config;
never bypass signature verification or trust the event body as payment proof.

### Environment configuration

Copy the example file, fill in the values, and export them before starting the app.
From the workspace root:

```bash
cp packages/starter/.env.example packages/starter/.env
# Edit packages/starter/.env with your local origin and test credentials.
set -a
source packages/starter/.env
set +a
```

The `.env` file is ignored by Git. Start the app from the same shell so the server receives the
variables. These entries do not auto-enable a provider: build account-scoped server adapters and
pass them through the host's `providerCheckout`, provider connection and webhook configuration.
Flutterwave v4 requires the OAuth client ID and client secret below; the v3 `FLUTTERWAVE_SECRET_KEY`
is not a v4 credential.

| Variable                                         | Purpose                                                                                                                                |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| `TANCOMMERCE_SITE_ORIGIN`                        | Canonical storefront origin for Stripe returns, recovery links, and review links. Use HTTPS for hosted stores.                         |
| `TANCOMMERCE_CHECKOUT_DESTINATION_INPUT`         | Show the shipping location, eligible shipping methods, and optional delivery street fields when the host validates this address basis. |
| `TANCOMMERCE_CHECKOUT_BILLING_DESTINATION_INPUT` | Show the limited billing location form for stores that calculate tax from the billing basis.                                           |
| `DATABASE_URL`                                   | Optional PostgreSQL connection for hosted stores; leave unset to use local PGlite.                                                     |
| `DATABASE_URL_UNPOOLED`                          | Direct PostgreSQL connection for CMS migrations when the runtime URL is pooled.                                                        |
| `TANCOMMERCE_SHOPPER_SECRET`                     | Stable, randomly generated server secret of at least 32 characters for signed guest sessions.                                          |
| `STRIPE_SECRET_KEY`                              | Stripe server key for the platform account. Use a test key for verification.                                                           |
| `STRIPE_WEBHOOK_SECRET`                          | Signing secret for the same Stripe account's destination at `/api/stripe/webhook`.                                                     |
| `PAYSTACK_SECRET_KEY`                            | Paystack server key for the configured account and environment. Use a test key for verification.                                       |
| `PAYSTACK_WEBHOOK_SECRET`                        | Signing secret for the same Paystack account's `/api/paystack/webhook` destination.                                                    |
| `FLUTTERWAVE_CLIENT_ID`                          | Flutterwave v4 OAuth client ID for the configured account and environment.                                                             |
| `FLUTTERWAVE_CLIENT_SECRET`                      | Flutterwave v4 OAuth client secret; keep it server-only.                                                                               |
| `FLUTTERWAVE_WEBHOOK_SECRET`                     | Secret used to verify the exact raw-body v4 webhook signature.                                                                         |
| `TANCOMMERCE_RECOVERY_KEY`                       | Separate stable, randomly generated server secret of at least 32 characters for guest recovery.                                        |

Subscribe the Stripe destination to `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, and `checkout.session.expired`. After adding an item, review the server-priced total at `/checkout`. The Stripe return opens the persisted status at `/checkout/result`, where the owner can explicitly cancel an unpaid session.

For Stripe marketplace payouts, create a connected-account event destination for
`payout.created`, `payout.updated`, `payout.paid`, `payout.failed`, and `payout.canceled`.
Point it at `/api/stripe/webhook` and set `STRIPE_CONNECT_WEBHOOK_SECRET` to its signing secret.
The storefront uses the platform API key to retrieve each payout on the associated seller account.

To email sellers after Stripe records a payout as paid, pass `stripePayoutEmail` with
`marketplaceId` and `resolveRecipient` when creating the storefront CMS. The resolver
returns the current seller email and the same immutable `sellerSubject` used during
onboarding. The event handler checks the current payout and seller mapping before sending.
Configure a mail adapter and forward its `idempotencyKey` if your provider supports
idempotent delivery.

For Stripe subscription renewal reminders, pass `subscriptionReminders` through
`stripeBilling` with per-plan lead days, a store contact email, and a callback
that returns the host's authenticated subscription-management page. Yearly and
multi-month plans may have two lead times; monthly or shorter plans accept one.
The host must invoke `processStripeBillingReminderJob()` from its own protected
scheduled task. Do not expose that job as a public route. The worker verifies
the current Stripe subscription, renewal date, upcoming invoice, and saved
payment method before sending through the injected mail adapter. Merchant-editable
CMS settings, trial-ending and price-increase notices, and UK cooling-off notices
are not included in this runtime slice.

### Guest order recovery

To enable delivery from `/checkout/recovery` and customer order notes, pass your mail adapter from
a server-only module during CMS initialization.

```ts
import { createStorefrontCms } from "./checkout-server.ts";
import { mailAdapter } from "./mail.server.ts";

export const cms = createStorefrontCms({ dataDir: ".data", mailAdapter });
```

Provide `mailAdapter` from a server-only module. For guest recovery, the adapter sends to the address
verified by Stripe. Customer note delivery uses the order's saved customer email. Use an
inbox-capturing adapter for local tests. See the [checkout smoke test](https://github.com/TanCommerce/tancommerce/blob/main/packages/create/scripts/smoke.mjs)
for replay, stock, and recovery scenarios.

The recovered order page lists purchased files while the recovery session is valid.
Downloads require a private media adapter and honor the original order’s limits and expiry.

### Staff customer directory

To show a staff customer directory, pass `staffCustomers` to `createStorefrontCms`.
Its `list` callback receives the authenticated CMS staff session, request, a page limit,
optional local cursor, partial name or email search, and inclusive UTC join dates. Scope
the query to the current store before applying filters or paging. Use local UUIDs for
customer references and cursors. Return null at the end of the list.

The `read` callback resolves a local customer reference within the same store. Return
the customer, up to 25 recent authorized order references and numbers, and up to 25
verified subscription references with provider and status. Use local UUIDs for
subscription references. The order links go through existing staff order authorization.
Derive customer identity and bindings from the host's verified records.

### Paystack and Flutterwave staff subscriptions

The staff subscription screen accepts an optional `listStaffBindings({ cursor, limit })` callback
on each configured `providerSubscriptions` integration. Enumerate verified bindings from the
current store’s private billing records. Return `{ items, nextCursor }` with each item shaped as
`{ reference, binding }`. The reference and optional next cursor are local UUIDs. Return null
for the last page and honor the requested limit, currently 25. Use stable pagination and validate
cursor ownership in the host query.

The starter verifies each row through the configured provider client. The staff response includes
the local reference and provider status. Access requires an interactive admin or editor session
with content-read permission.

To enable Flutterwave staff activation and deactivation, configure `flutterwave.staffLifecycle`.
Its `resolveBinding(reference)` callback must resolve the local UUID in the current store's
private billing records. Its `recordIntent` callback must durably record the staff actor,
reference, action, and request UUID before returning. Make this callback idempotent and reject
reuse of a request UUID with different details. The starter requests the change after that write
and confirms the result with a fresh Flutterwave read. Activation requires a client with the
`activate` method, such as the Flutterwave v3 plan subscription client.

Paystack staff controls use the same `staffLifecycle` contract on the `paystack` integration.
The Paystack client disables renewal using the email token from the verified provider record.
The token stays server-side. The starter confirms that the subscription is non-renewing or
cancelled. Paystack refused reactivation of a disabled subscription in sandbox, so the staff
screen offers disable only.

### Local Paystack checkout acceptance

The `packages/starter/scripts/paystack-acceptance-local.mts` runner uses the test credentials in
`packages/starter/.env`, starts its webhook handler on loopback port `5176`, and creates one NGN
100.00 hosted test checkout. It needs an HTTPS tunnel forwarding to that port. Set the tunnel's
origin as `PAYSTACK_TUNNEL_ORIGIN` and configure the Paystack test webhook destination as
`<origin>/api/paystack/webhook` before starting the runner.

Create a private local directory for the route token, checkout state, cookie, and isolated PGlite
data, then run the script from the workspace root:

```bash
export PAYSTACK_ACCEPTANCE_DIR="$(mktemp -d)"
chmod 700 "$PAYSTACK_ACCEPTANCE_DIR"
openssl rand -hex 24 > "$PAYSTACK_ACCEPTANCE_DIR/route-token"
chmod 600 "$PAYSTACK_ACCEPTANCE_DIR/route-token"
export PAYSTACK_TUNNEL_ORIGIN="https://your-test-tunnel.example"
node packages/starter/scripts/paystack-acceptance-local.mts
```

The runner refuses a non-test API key and requires a `whsec_` webhook signing secret. It verifies
the integration scope from Paystack account readbacks and polls the persisted order status after
payment. This one-item checkout does not establish seller split or payout acceptance; keep those
claims gated until same-account two-seller checkout, notification, payout, refund, and recovery
scenarios have passed with eligible test sellers.

On 2026-12-27, a test-mode hosted NGN 100.00 charge completed and Paystack's transaction
verification endpoint returned `success` for the exact NGN 100.00 reference. No valid signed
webhook was observed, so the TanCommerce order remained pending. This establishes provider charge
acceptance only, not application settlement or marketplace split acceptance.

For an app outside the monorepo, use the [scaffold CLI](../create/README.md).
The CLI's default template is catalog-only. Use `--checkout` with the published creator for a single-merchant checkout example. The [checkout example guide](../create/README.md#create-a-checkout-example)
describes the generated setup and its 0.x limitations. Real Stripe test-mode settlement and a
retryable card decline have been verified in a fresh generated candidate; actual HTTPS guest
recovery and external mail delivery remain separate verification steps.

### Catalog page size

Open **Store catalog** in the CMS admin to set the default number of products per storefront page, from 1 to 100. The default is 12. Search and category or tag filters apply before pagination.

### Optional newsletter

Provide `newsletter: { admit, subscribe }` to `createStorefrontCms` and set
`TANCOMMERCE_SITE_ORIGIN` to the canonical storefront origin. `admit` applies the
host's public signup limits. `subscribe({ email })` submits the address to a
newsletter provider, which manages confirmation and unsubscribe. The footer links
to `/newsletter` when signup is configured. The form requires the shopper to
select the consent checkbox.

### Stripe Tax checkout in sandbox

Pass `stripeCheckoutTax: { account, environment: "test", addressSource: "shipping" }`
to `createStorefrontCms` with a Stripe sandbox key for that account. Enable the
checkout destination form with `TANCOMMERCE_CHECKOUT_DESTINATION_INPUT=true`. For
`addressSource: "billing"`, enable `TANCOMMERCE_CHECKOUT_BILLING_DESTINATION_INPUT=true`.
A host can also provide `taxCodeForItem` and `shippingTaxCode`. Stripe Tax uses the
reviewed quote's discounted line amounts and selected shipping charge.

This sandbox option supports single-store Stripe checkout with exclusive tax and
server-allocated coupon discounts. Existing tax resolvers, marketplace allocation,
and additional host fees require separate pricing support. Keep CMS event dispatch
running so verified Stripe payments can record the confirmed calculation. Production
enablement and automated refund reversals remain open.

To include Paystack subscription alerts in the staff recurring revenue page,
set `providerSubscriptions.paystack.listReportBindings` in your server-side
`createStorefrontCms` configuration. The async iterable must yield the
store's verified subscription, customer, and plan bindings, using the
same Paystack integration as the configured client. The page rechecks
each distinct subscription through the client and counts the
[Paystack attention status](https://paystack.com/docs/payments/subscriptions/#understanding-subscription-statuses).
A failed read displays the count as unavailable.

### Seller account enrollment

When enabling marketplace seller applications, pass a `sellerEnrollment`
option to `createStorefrontCms`. Supply `signUpUrl` and/or `signInUrl` callbacks that
accept the local return path and point to your host account pages. Each
callback receives `/seller/apply`. Use HTTPS and have your account flow
return the shopper to that path after verification. The storefront then
uses the verified host account to submit the private application.
