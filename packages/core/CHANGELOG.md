# tancommerce

## 0.10.0

### Minor Changes

- 8f0673e: Let signed-in shoppers find their existing Stripe subscriptions from the account page.
- a1b3b10: Add an owned saved simple product to the shopper's cart using current catalog pricing and stock.
- 398b37c: Add an account-scoped operation for renaming saved product lists without replacing their products.

## 0.9.0

### Minor Changes

- ff523de: Support including-tax and excluding-tax tokens in catalog price suffixes.

## 0.8.0

### Minor Changes

- 8e79586: Allow staff to refund part of a saved shipping or fee charge with server-allocated tax.

## 0.7.0

### Minor Changes

- f211404: Add staff-only local catalog readiness checks for variant identifiers and positive prices.
- ed3b219: Add authorized, versioned coupon policy blueprint export and atomic import.
- be94953: Allow hosts to opt in to shopper-controlled Stripe payment collection pause and resume.
- a851d96: Add a staff-authorized merchandise profit report using saved order cost and refund allocations.
- fb2fa53: Add staff-managed order retention preferences and a host-facing retention planner.
- 921cb33: Require a host `resolveCashCurrency` policy for POS and expose authorized POS capabilities. Cash quotes and completion reject currencies outside the location policy.
- ebc72b1: Allow authorized staff to record verified POS cash refunds through the manual refund ledger using the new `record_pos_cash` authorization action.
- 0976a18: Expose an authorized, versioned POS catalog snapshot for host delivery with explicit unsupported destinations.
- 8c5d589: Add staff-authorized POS cash order history, verified receipt data and opt-in email delivery to the address captured with the sale.
- fb802bd: Add opt-in, staff-authorized POS quotes and cash sales using shared checkout pricing, inventory and order records. Host applications must supply location authorization and adjustment resolvers.
- 4a3aa2d: Add optional host-authorized POS action grants for limited staff sessions, with independent location authorization.
- 2e9ccf8: Add private CMS-managed POS store identity and receipt channel settings. Receipt email and print-data operations now require the corresponding enabled policy.
- a2d1479: Show signed-in shoppers an estimate of their next Stripe subscription invoice when Stripe can preview it.
- f96f0c1: Add ID-based UCP catalog lookup over host-authorized snapshots.
- 0cdeadd: Add a bounded UCP catalog product projection for host integrations.
- bb0d3d3: Add bounded UCP catalog search over host-authorized product snapshots.
- d7cdf6a: Add host-facing UCP product detail selection and availability projection.

### Patch Changes

- d2365ee: Return a stable unavailable reason when a selected checkout provider is unconfigured or cannot satisfy its server-side requirements.

## 0.6.0

### Minor Changes

- 8286e68: Add staff-managed selling country restrictions enforced against checkout billing locations.
- 4cc467b: Add a catalog date and newest-first product sorting, with stable ordering for equal or missing dates.
- 1347ce7: Allow authorized staff to revoke and restore eligible order download grants without resetting their limits or expiry.
- 3900a32: Add a grouped-product cart operation and a starter form that submits selected simple children together.
- f249830: Show validated active manual fulfillment tracking to the order owner.
- 82cb63f: Support customer-requested Stripe subscription cancellation at period end and renewal restoration for verified storefront subscriptions.
- 381a067: Allow authorized staff to fulfill a bounded selection of eligible single-store orders with individual outcomes.
- f249830: Allow authorized staff to void a local fulfillment record while retaining its audit history.
- 2d3b026: Export authorized order summaries for the current staff order-list page as CSV.
- e5abbf9: Add a staff-managed public store name and display it in the starter storefront.
- a9215d6: Add staff-managed cart navigation after adding products to the starter cart.
- ab8a21d: Support optional plain-text checkout instructions and show them to authorized store staff.
- 58eb8bf: Allow hosts to offer optional free trials when signed-in shoppers subscribe through Stripe Checkout.
- 966c52a: Expose published catalog attribute counts for faceted storefront filters.
- d6fe4ca: Support scheduled external product sale prices in the public catalog projection.
- 305e441: Add staff-managed storefront currency presentation settings and a reusable money formatter. Amounts and payment currencies are unchanged.
- 261f4a4: Expose published variable-product attribute choices and resolve unique exact variation selections on the server.
- 6f78880: Add host integration APIs for Stripe hosted subscription Checkout, billing webhook reconciliation, and payment failure email through the configured mail adapter.
- fa7804e: Add opt-in abandoned cart reminders with expiring single-use restore links, opt-out, and checkout repricing.
  The checkout generator also provides an empty start command and pins TanStack Start to the version tested with its Router.
- 59440f3: Send Stripe subscription signup and paid renewal confirmations, and report gross monthly recurring revenue for the configured storefront.
- 8333ea4: Allow authorized staff to cancel unfulfilled unpaid bank-transfer and cheque orders and restore allocated stock once.
- 1228366: Add private product and variation dimensions and pass trusted measurements to host shipping rules.
- 3c65619: Add published product attributes and multi-value catalog filtering.
- bdfdf31: Rank catalog searches by title relevance and support multiple terms, quoted phrases and exclusions.
- 23e963b: Add a Stripe-hosted customer portal for updating payment methods, viewing invoices, and cancelling subscriptions.
- f249830: Record authorized partial single-store order fulfillments with idempotent requests and quantity checks.
- 2387241: Add staff-managed guest checkout policy and enforce host-resolved account identity when guest checkout is disabled.
- 45eb488: Export ordered upsell and cross-sell SKUs for representable simple products and report omitted links.
- 2fddf17: Import ordered upsell and cross-sell links for simple products by unique SKU in an atomic CSV transaction.
- 5b04599: Add opt-in signed order lifecycle notifications through CMS event handlers and a host-controlled delivery transport.
- 411cf50: Preserve validated product slugs in CSV imports and exports for migration and reconciliation.
- 8d2d3e9: Add opt-in Relay and Fez checkout rates, mixed-package offers, paid-order shipment booking and tracking, standalone weight rates, and pickup details with optional cross-zone availability.
- 7f69dd3: Show shoppers verified Stripe trial, billing period, and scheduled cancellation dates on their subscription page.
- 5efd3ed: Add CMS-managed store visibility settings, a server-side policy decision, and starter administration and request enforcement.
- e479a61: Add catalog popularity ordering based on recorded order quantities and expose it in the starter when supported.
- 1101d61: Add authorized, revision-checked merchant reference editing while preserving order line details.
- 899884e: Require a verified contact email when creating Stripe recipient accounts.
- ec2df58: Add a staff-controlled checkout payment selection preference and enforce it when starting payment.
- 4f01b7f: Add private account-scoped saved product lists and include them in commerce data exports.
- 7afe7a8: Preserve validated wildcard attribute selections through cart, checkout and order snapshots.
- f8cdb2e: Expose ordered wildcard variation matching with explicit unsupported cart outcomes until selections can be persisted.

### Patch Changes

- b8dc6d6: Expose the published brand on product detail catalog results for social metadata.
- 3176586: Send customer email when an eligible single-store refund is recorded. Use the host mail adapter and CMS dispatch to deliver plain-text and HTML notices with a stable per-refund delivery key.
  Order confirmation and completion emails also include an HTML alternative.
- 25057cd: Add a staff-managed plain-text checkout privacy notice to the starter and core operations.
- 55f98bd: Clear the confirmed cart after a verified payment and successful stock allocation when the shopper has not changed it. Preserve later cart edits and leave failed or unresolved payments untouched.
- b107322: Add a native product gallery field and expose its images on product details.
- 664f59e: Add staff-managed commerce mail sender and reply-to settings for hosts using the mail identity adapter.
- c25e75d: Add a staff-managed CMS media placeholder for products without an image.
- 4b824c3: Add CMS-managed POS product visibility and staff-only catalog and GTIN lookup operations.
- 364c710: Import and export simple-product dimensions in the configured store unit, converting recognized CSV units on import.
- fde4d1d: Persist Stripe checkout attempts within the active CMS storage transaction so marketplace checkout does not start a nested transaction.
- 84995cc: Expose active sale date boundaries in public catalog variants for storefront metadata.
- 443ae00: Calculate gross recurring revenue with exact fractional minor units before rounding each currency total.
- 2698f10: Use the latest verified hosted invoice URL for Stripe dunning emails when Stripe rotates the link between reads.
- b58f928: Add staff-managed store weight-unit settings to the commerce admin and starter.

## 0.5.0

### Minor Changes

- c418470: Add per-query multi-select catalog availability filters for in-stock, out-of-stock, and on-backorder products.
- af4b459: Expose the public catalog product type and add tax-aware price metadata to simple-product social previews.

### Patch Changes

- c3a0fcb: Order decimal product IDs numerically for stable catalog sort ties, including IDs larger than JavaScript's safe integer range.

## 0.4.0

### Minor Changes

- d6ed7cb: Add opt-in order withdrawal intake, staff review and notification operations, with starter pages for shoppers and authorized staff.

## 0.3.0

### Minor Changes

- ab8fca0: Add a paginated, host-verified account commerce data export with private order and address scope.
- f01d316: Allow authorized staff to export a bounded selection of product SKUs for migration reconciliation.

## 0.2.0

### Minor Changes

- 3efa8b4: Add CMS-managed product upsells and cross-sells with visibility-aware public catalog reads.
- 8598415: Add a staff-editable store reply to approved product reviews and expose it in the storefront review projection.
- cfc7c42: Support validated public catalog filters for currency and price, availability, and approved rating before pagination.
- 5863177: Support multiple published category and tag selections in public catalog queries.
- cdf2d4c: Support WooCommerce Min/Max product quantity metadata in the existing simple-product CSV export, preview, and import operations.
- 0bc8f1b: Add a spam status for staff review moderation and prevent order review links from restoring spammed reviews.
- 63215b4: Add optional variation MPN editing and public catalog output.
- 7c0118d: Add optional product MPN to CMS editing, catalog reads, and simple-product CSV import and export.
- dd428d2: Support server-resolved product-level marketplace commission overrides with product, seller, and store precedence.
- ee8dcd3: Add a staff managed default catalog page size, with revision checks and an optional explicit size for catalog queries.

## 0.1.1

### Patch Changes

- b825946: Simplify the core npm guide and update package links for the stable 0.x setup path.

## 0.1.0

### Minor Changes

- b6a9f92: Add owner-authenticated background CSV export operations for the downloads report.
- a461433: Include store-local hourly authorization totals for one-day downloads reports.
- 0d6d088: Add parent-product totals to the staff product sales report.
- f8a2ed1: Add a staff-authorized single-store refund activity report and starter admin page.
- c343149: Add selected-product comparison to the staff product sales report.
- c22666f: Add staff-owned background delivery for multi-page category sales CSV exports.
- bc85a70: Add server-derived per-variation sales chart totals and show a separate chart for each sold variation of a selected variable product.
- 42162ad: Add durable, staff-owned background delivery for multi-page product sales CSV exports when a host supplies current staff-session resolution, a secure report origin, mail delivery, and scheduled CMS events.
- 61011e6: Add current product stock status and quantity to product sales rows and product-group CSV exports.
- 83503fd: Add store-local date presets to the product sales report.
- 6db8730: Filter product sales report rows and CSV exports by product categories.
- 95d5dd2: Add server-derived per-product daily and hourly totals for product sales comparisons.
- 90d544d: Add confirmed refund-tax adjustments to the staff tax report, preserving missing timestamps and allocations as incomplete evidence.
- e67599e: Expose a server-derived shopper notice when a notify-policy cart quantity exceeds current tracked inventory, and show it on the starter cart and checkout review.
- e0884f3: Add host-authorized offline payment settings, order, receipt, and cash-on-delivery operations.
- 54ad61c: Add private merchant out-of-stock threshold alerts alongside low-stock alerts in the checkout runtime and generated starter admin.
- 70da9ba: Add shopper catalog ordering by active low-to-high and high-to-low price.
- b18f162: Expose approved product rating summaries in catalog results and support average-rating sorting.
- 5f3c242: Add a private store setting to enable or disable coupon codes.
- 59e4b36: Publish the experimental multi-vendor payment APIs in a compatible alpha set. Marketplace payment and seller capabilities remain gated by account-specific provider evidence.
- e466753: Add private customer-visible order notes with shopper-scoped reads and queued mail notifications.
- 6313a1e: Add store-wide and per-product controls for enabling product reviews.
- 708b4dd: Add opt-in delayed review requests for eligible single-store orders, with private bearer links, durable delivery, and explicit partial-refund exclusions.
- ef4843e: Support bounded WooCommerce-style quantity, merchandise-cost, and percentage flat-rate formulas in saved shipping methods, with server-derived checkout evaluation and explicit unsupported outcomes.
- dee948e: Support host-verified tax-exempt checkout calculations and inclusive base-tax adjustment.
- b98ef11: Expose safe refund method and confirmed refund totals in authorized store order details.
- e7a296e: Support untracked product variants configured as available on backorder, with explicit catalog availability and checkout acceptance.
- 3906e12: Add private CMS shipping-zone locations and a server-side country, region, and postcode resolver.
- 5a4a838: Add product and variant shipping-class assignment and reprice fixed flat rates by distinct class.
- b767463: Support private WooCommerce-compatible allowed billing emails on coupons and reject mismatches before hosted checkout starts.
- 1d6c7e1: Add staff-managed product brands and server-validated coupon brand inclusion and exclusion rules.
- 7d5ae81: Add inclusive coupon spend limits against the current merchandise subtotal.
- ac0dd91: Enforce global and per-shopper coupon usage limits across active checkout holds and paid orders.
- 0535b12: Add private, idempotent staff order notes to authorized order administration.
- bf223d4: Add variant sale prices with store-timezone-aware schedules and server-side catalog and checkout repricing.
- da31c4a: Add private, double-opt-in back-in-stock notifications with host-owned admission and email delivery.
- 27ed4ab: Add CMS product categories and public catalog category filtering, including published descendants.
- 601ae80: Add stable title ordering and pagination for the public catalog.
- 50bd4b9: Add published product tag listing and catalog filtering.
- fa375bc: Add published catalog search by product title, description, and active variant SKU, and expose it in generated storefronts.
- 8edd695: Allow hosts to bind existing Stripe saved cards to an authenticated shopper during single-store checkout.
- 9dfa761: Send retryable customer notices when authorized staff completes eligible single-store orders.
- 1620549: Support WooCommerce-style coupon targeting for individual product variants.
- 0561bc2: Add host-authorized staff order listing and detail operations.
- 3eb719a: Add configured fixed-cost local pickup methods to checkout quotes.
- 710351b: Include eligible free-shipping methods in server-priced checkout quote discovery.
- 17ad136: Add safe external product catalog actions and prevent local checkout of external items.
- dd1949c: Add optional product and variant quantity rules, with checkout validation and
  transaction coordination for concurrent rule changes.
- 0081764: Complete valid zero-total orders without a payment-provider charge.
- 936098e: Expose host-authorized seller reads of sanitized Stripe connected-account payout observations.
- b38dd97: Add an ordered grouped-product catalog projection and prevent grouped parent variants from being purchased.
- 5488c39: Compose tax-inclusive product prices in checkout quotes while keeping included tax out of the charge twice.
- 140760d: Add staff-managed low-stock alert settings and durable merchant email notifications for inventory threshold crossings. Include the updated checkout starter in the next creator release.
- 29f5429: Add CMS-staff tax-rate CSV preview, atomic import, export, and starter administration.
- a7fa6b5: Add revision-checked, staff-only store tax settings operations for the merchant admin.
- 11a1f7d: Add a CMS product-editor input for private downloadable files, with staff-authorized uploads through the host media adapter. The checkout starter template targets the compatible core release.
- 43876ae: Add staff-authorized order totals and recorded-refund summaries by currency.
- 648db16: Add a staff-authorized order and payment status report with store-local date filters to the core API and starter Orders screen. Persist trusted order placement times from checkout through settlement so reports use a stable date field.
- 6bf4858: Add a staff-only saved-order tax report grouped by store-local placement date and saved rate ID.
- df99db5: Support store-managed backorders with checkout-safe stock allocation and order visibility in generated storefronts.
- 50a6bef: Load the store shipping-tax class policy from private CMS settings and pass it to checkout pricing with quote invalidation when that policy changes.
- a38980c: Add server-priced multi-seller checkout, provider-scoped payment operations, seller onboarding,
  fulfillment payouts, refund coordination, and recovery workflows. Keep Paystack split and Flutterwave
  v4 transfer capabilities gated on verified provider account evidence.
- 4116931: Support staff-configured checkout tax-total display and literal storefront price suffixes.
- 96f8145: Compose validated coupon discounts, matched tax rates, product tax status, and shipping tax into a line-level checkout tax result for exclusive-price checkouts.
- c7094f3: Add private shopper carts, server-priced Stripe checkout, stock reservations,
  payment settlement and recovery. Support variants with untracked inventory and
  an explicit availability status.
- b070b47: Add host helpers for private digital-download delivery with transactional count revalidation.
- dcda2a0: Expose validated, server-derived product tax status and class to trusted checkout adjustment callbacks.
- 91761bf: Add trusted per-line checkout coupon pricing so hosts can apply coupons after tax-exempt inclusive-price adjustments.
- f3f2e33: Add an authorized staff operation to complete eligible paid single-store orders.
- 79c1d2d: Add private order-linked download grants with shopper ownership, expiry, request limits, and host-side authorization.
- 449f8c3: Support WooCommerce-compatible item limits for percentage and fixed-product coupons.
- 6539e02: Support private shipping-method tax status in trusted checkout pricing.
- 86ef920: Include approved review aggregates in single-product catalog reads so storefront product detail pages can show the same rating summary as catalog cards.
- 4c020c9: Add an authorized, idempotent operation for recording externally completed offline-payment refunds.
- 2bdd3dc: Keep checkout and tax-adjusted storefront pricing usable for products and saved shipping settings that reference a soft-deleted tax class. Retained rates for removed classes no longer apply.
- 180e6f7: Enable native CMS staff moderation for verified product reviews, with server-side publication guards and review queue columns.
- 1190722: Validate zero-amount free-shipping coupons and configured free-method requirements during checkout quote and confirmation.
- 17df4a2: Add owner-scoped shopper order history and detail operations.
- f1525fe: Support private store tax-address and price-inclusion policies in checkout quotes.
- d79d70e: Persist validated checkout tax allocations by line and rate in the accepted quote and paid order pricing snapshot.
- da234d0: Support private independent and sequential coupon calculation policies with WooCommerce-compatible ordering.
- 12ef781: Reject checkout tax breakdowns that charge shipping tax under a class different from the server-resolved store policy or when no inherited class applies.
- 5f0cdf8: Add revision-checked store settings for stock visibility and quantity display, and apply them to public catalog results and the checkout starter.
- cfd4eaf: Allow authorized itemized refunds to restore inventory that the original checkout reduced, with retry-safe recording for offline and confirmed Stripe refunds.
- 99fc6b1: Add trusted, tax-aware checkout fee lines to quotes and paid-order pricing snapshots.
- bfb5147: Persist owner-scoped shipping method selection and revalidate destination and configured flat-rate pricing before checkout.
- 982bd1e: Add staff-managed positive stock hold durations and independent Stripe session expiry to checkout-enabled starters.
- 11bd273: Add a staff-only tracked-stock report operation with threshold filters, search, and paging.
- 2dd17b0: Apply the configured out-of-stock threshold to tracked catalog, cart, and checkout availability.
- 215c31b: Add staff-configurable product and variant low-stock alert amount overrides with store-setting fallback.
- 21c1b1f: Support WooCommerce-compatible per-line and subtotal checkout tax rounding.
- 3bbd689: Enforce one-per-order product inventory policy in cart and checkout operations.
- 0eb4df4: Add a staff-managed additional tax-class catalog and reject checkout products that reference an unconfigured class.
- 47c4e8f: Add durable merchant email notifications for permitted managed-stock backorders and expose the setting in the generated starter admin.
- 04dee28: Add private merchant catalog ordering and use it as the default storefront sort.
- e1a4b94: Allow stores to disable product star ratings or make them optional while preserving server-side review validation and unrated review display.
- dd44a57: Add an authorized, idempotent Stripe refund operation for single-store orders.
- 2cf76b4: Add an optional CMS admin input for assigning published tax classes to products and tax-rate rows by their canonical slug. Keep the published catalog starter compatible with its pinned core while the checkout starter opts into the new renderer.
- de458dd: Redact raw variant fields from generic public CMS reads; use the catalog projection for shopper-visible variant data. Published variant IDs remain visible under the pinned CMS public-read behavior.
  
  Update the quantity-rule extension to resolve public variants safely when raw fields are protected. The core and extension releases must be coordinated for stores using the public quantity-rule operation.
- 7bd21fd: Add private percent, fixed-product, and fixed-cart coupons to the checkout quote flow, with server-side validation, order pricing snapshots, and starter review controls.
- 35c8a1c: Add product and category targeting to checkout coupons and align fixed-cart allocation with WooCommerce's per-quantity distribution.
- 00143f5: Send retryable customer confirmations for paid and zero-total single-store orders.
- 7f93297: Recalculate tax-inclusive catalog prices from the store tax location to the shopper destination.
- a8a21a8: Send private, retryable customer notices for managed backorders configured to notify shoppers, and document the supported starter behavior.
- 68dec74: Add private product-level backorder defaults with per-variant inheritance and overrides.
- 7e388f6: Add staff controls for verified-purchase review eligibility and verified-owner labels.
- b7b2e55: Support tax-adjusted catalog and cart price displays without changing checkout quote totals.

### Patch Changes

- 8735d8d: Add a staff-only customer email search to download reports and CSV exports.
- c4c9914: Add a staff-authorized CSV export for recorded private-download events.
- 661ac52: Show currency-aware summary metrics and percentage trends in the category sales report.
- d739182: Add exact internal order ID filtering to the staff downloads report and CSV export.
- 50b0d43: Add an exact order-number filter to download reports and CSV exports.
- 588f5e1: Include current product categories in staff product sales report rows.
- 2520c99: Add private, revision-checked store week-start settings for category report charts.
- dbebb26: Record private download authorizations and expose a staff downloads report in the starter.
- 3cfc316: Add total row counts to category sales reports so the starter can support configurable page sizes and direct page-number navigation.
- d0c069b: Show current variant stock status and quantity in the product sales report.
- 021e086: Add bounded multi-category comparison to the staff category sales report.
- 1d10595: Add previous-period and previous-year sales comparisons to the staff category report.
- 1354d2b: Add a staff-authorized category-name picker for category sales comparison.
- 216790a: Add daily whole-store series to the category sales report and show accessible metric, period, and line/bar chart controls in the starter.
- 57233c6: Add a staff-authorized category sales CSV export with explicit row limits.
- b46e17c: Add a staff-authorized product category sales report with parent rollups.
- 8c3e850: Record staff-only product costs, snapshot single-store checkout costs on orders, include simple-product COGS in product CSV, and show recorded item-refund cost outcomes in order administration.
- b96dcc3: Add bounded multi-coupon comparison filters to the staff coupon sales report.
- e9392c0: Add a staff coupon sales report from saved checkout pricing snapshots.
- 24068df: Add filter-aware daily and hourly product sales chart data, and show current and comparison period trends in the starter.
- ab0e18f: Add a staff-authorized, bounded product sales report CSV export with explicit completeness metadata and spreadsheet formula protection.
- f47926d: Add a staff-authorized product sales report from saved order pricing and allocated refunds.
- 64a3e64: Add saved shipping charges and recorded shipping refunds to the authorized staff order report, with explicit incomplete-data warnings.
- 0054ddc: Add configurable All/Any matching for supported download report filters.
- 9ee7277: Add product-title search to the staff downloads report and CSV export.
- c5d5eb1: Add date and product-title sorting to the staff private-download report and CSV export.
- 2dd4ec3: Add staff-authorized product-group rows to the product sales CSV export.
- 7786b64: Link download report product and order rows to scoped staff reports.
- 4f4c4d8: Keep the timed checkout-storage failure assertion observable to Vitest v5.
- f66d9d3: Add authorized store-local hourly totals to one-day category sales reports.
- 6de0e2e: Add an aggregate staff report for account and guest orders.
- 313538c: Add a single-rate tax arithmetic helper for line prices in integer minor units.
- ebaf14c: Add a staff-only WooCommerce-shaped product CSV export for supported simple products.
- ea0f31e: Support coupon rules that reject carts containing an active scheduled sale item.
- a08ce6a: Fix the existing-host installation command in the package README.
- 6f95e23: Accept WooCommerce comma decimal separators in flat-rate cost formulas.
- a262c40: Add destination-based tax rate selection for already-loaded trusted rate candidates.
- f10a51e: Support continent-based shipping zone locations using the WooCommerce 11.3.2 country mapping.
- c3e66f9: Apply the upstream CMS content theme fix while it is under review.
- 2b9d933: Improve package README navigation and clarify installation and configuration guidance.
- f27ecda: Add inclusive and exclusive arithmetic for multiple regular tax rates on one line.
- bf64ccb: Add server-derived item, shipping, fee, and tax allocations to authorized single-store refunds.
- 77361dd: Update the Stripe SDK to 23.4.0.
- 4d3967d: Support ordered coupon stacking and WooCommerce-style individual-use coupons.
- 7c2819c: Add saved flat-rate shipping costs with explicit currency and validate the selected amount against its enabled method and destination zone during checkout.
- 6ca6506: Support private product weights and flat-rate weight formulas.
- ccc2c42: Align coupon expiry checks with WooCommerce's second-level timestamp boundary.
- 04f9036: Add a targeted public product lookup so storefronts can load product and cart details without reading the entire catalog.
- a88bc68: Allow generated storefronts to resolve host-authenticated shopper identities and expose host-owned saved billing and shipping addresses.
- 62265b0: Improve npm-facing package descriptions and setup guidance.
- c5f8dd6: Load enabled saved shipping methods for a resolved zone in configured order.
- b27aa34: Load saved private shipping-zone settings regardless of editorial publication state.
- abe9de3: Run payment event, inventory, marketplace refund, fulfillment, and seller transfer race checks against PostgreSQL in CI.
- 53b15c1: Account for active stock holds from other checkouts when showing notify-backorder notices in carts and checkout quotes.
- 0e97b9b: Add staff-only WooCommerce 11.3.2 simple-product CSV preview and atomic SKU-based import to the CMS product CSV operations.
- bb76091: Display approved product reviews and let eligible shoppers submit feedback from the starter storefront.
- fe6fe27: Persist validated tax-class, location, priority, compounding, and shipping eligibility fields for tax-rate configuration.
- 903294d: Add inclusive and exclusive line arithmetic for ordered regular and compound tax rates.
- 4be990d: Match WooCommerce 11.3.2 percentage coupon remainder rounding and price-ordered discount allocation.
- a85d374: Load validated published CMS tax-rate records into destination matcher candidates.
- 179d339: Add a private, owner-scoped checkout destination to shopper carts and expose it to trusted checkout adjustment resolvers.
- 313b230: Allow single-store itemized refunds to select a quantity, with server-derived partial amounts and tax allocations.
- 5b0c051: Add verified-purchase product review submissions with private authorship and pending moderation.
- 8feedbe: Internal cleanup for CMS-aligned hygiene gates and pre-push intensity; no intentional public API change.
- 9faf836: Support WooCommerce-style virtual shipping flags for simple products and variations, and omit shipping for virtual-only checkout.
- 8f8f234: Support staff-managed WooCommerce-style catalog visibility for published products.
- 4b0041e: Clarify the implemented shipping tax-class policy and cover WooCommerce's standard-class priority when a cart contains mixed tax classes.

## 0.1.0-alpha.15

### Minor Changes

- 8edd695: Allow hosts to bind existing Stripe saved cards to an authenticated shopper during single-store checkout.
- a7fa6b5: Add revision-checked, staff-only store tax settings operations for the merchant admin.
- 43876ae: Add staff-authorized order totals and recorded-refund summaries by currency.
- 6bf4858: Add a staff-only saved-order tax report grouped by store-local placement date and saved rate ID.
- 11bd273: Add a staff-only tracked-stock report operation with threshold filters, search, and paging.

### Patch Changes

- ebaf14c: Add a staff-only WooCommerce-shaped product CSV export for supported simple products.
- 77361dd: Update the Stripe SDK to 23.4.0.
- a88bc68: Allow generated storefronts to resolve host-authenticated shopper identities and expose host-owned saved billing and shipping addresses.
- 0e97b9b: Add staff-only WooCommerce 11.3.2 simple-product CSV preview and atomic SKU-based import to the CMS product CSV operations.
- 313b230: Allow single-store itemized refunds to select a quantity, with server-derived partial amounts and tax allocations.

## 0.1.0-alpha.14

### Minor Changes

- e67599e: Expose a server-derived shopper notice when a notify-policy cart quantity exceeds current tracked inventory, and show it on the starter cart and checkout review.
- e0884f3: Add host-authorized offline payment settings, order, receipt, and cash-on-delivery operations.
- 54ad61c: Add private merchant out-of-stock threshold alerts alongside low-stock alerts in the checkout runtime and generated starter admin.
- 70da9ba: Add shopper catalog ordering by active low-to-high and high-to-low price.
- b18f162: Expose approved product rating summaries in catalog results and support average-rating sorting.
- e466753: Add private customer-visible order notes with shopper-scoped reads and queued mail notifications.
- 6313a1e: Add store-wide and per-product controls for enabling product reviews.
- 708b4dd: Add opt-in delayed review requests for eligible single-store orders, with private bearer links, durable delivery, and explicit partial-refund exclusions.
- dee948e: Support host-verified tax-exempt checkout calculations and inclusive base-tax adjustment.
- b98ef11: Expose safe refund method and confirmed refund totals in authorized store order details.
- e7a296e: Support untracked product variants configured as available on backorder, with explicit catalog availability and checkout acceptance.
- 1d6c7e1: Add staff-managed product brands and server-validated coupon brand inclusion and exclusion rules.
- 0535b12: Add private, idempotent staff order notes to authorized order administration.
- da31c4a: Add private, double-opt-in back-in-stock notifications with host-owned admission and email delivery.
- 9dfa761: Send retryable customer notices when authorized staff completes eligible single-store orders.
- 1620549: Support WooCommerce-style coupon targeting for individual product variants.
- 0561bc2: Add host-authorized staff order listing and detail operations.
- 0081764: Complete valid zero-total orders without a payment-provider charge.
- 936098e: Expose host-authorized seller reads of sanitized Stripe connected-account payout observations.
- 140760d: Add staff-managed low-stock alert settings and durable merchant email notifications for inventory threshold crossings. Include the updated checkout starter in the next creator release.
- 29f5429: Add CMS-staff tax-rate CSV preview, atomic import, export, and starter administration.
- 11a1f7d: Add a CMS product-editor input for private downloadable files, with staff-authorized uploads through the host media adapter. The checkout starter template targets the compatible core release.
- 648db16: Add a staff-authorized order and payment status report with store-local date filters to the core API and starter Orders screen. Persist trusted order placement times from checkout through settlement so reports use a stable date field.
- df99db5: Support store-managed backorders with checkout-safe stock allocation and order visibility in generated storefronts.
- 4116931: Support staff-configured checkout tax-total display and literal storefront price suffixes.
- b070b47: Add host helpers for private digital-download delivery with transactional count revalidation.
- 91761bf: Add trusted per-line checkout coupon pricing so hosts can apply coupons after tax-exempt inclusive-price adjustments.
- f3f2e33: Add an authorized staff operation to complete eligible paid single-store orders.
- 79c1d2d: Add private order-linked download grants with shopper ownership, expiry, request limits, and host-side authorization.
- 86ef920: Include approved review aggregates in single-product catalog reads so storefront product detail pages can show the same rating summary as catalog cards.
- 4c020c9: Add an authorized, idempotent operation for recording externally completed offline-payment refunds.
- 2bdd3dc: Keep checkout and tax-adjusted storefront pricing usable for products and saved shipping settings that reference a soft-deleted tax class. Retained rates for removed classes no longer apply.
- 180e6f7: Enable native CMS staff moderation for verified product reviews, with server-side publication guards and review queue columns.
- 17df4a2: Add owner-scoped shopper order history and detail operations.
- f1525fe: Support private store tax-address and price-inclusion policies in checkout quotes.
- 5f0cdf8: Add revision-checked store settings for stock visibility and quantity display, and apply them to public catalog results and the checkout starter.
- cfd4eaf: Allow authorized itemized refunds to restore inventory that the original checkout reduced, with retry-safe recording for offline and confirmed Stripe refunds.
- 99fc6b1: Add trusted, tax-aware checkout fee lines to quotes and paid-order pricing snapshots.
- 982bd1e: Add staff-managed positive stock hold durations and independent Stripe session expiry to checkout-enabled starters.
- 2dd17b0: Apply the configured out-of-stock threshold to tracked catalog, cart, and checkout availability.
- 215c31b: Add staff-configurable product and variant low-stock alert amount overrides with store-setting fallback.
- 21c1b1f: Support WooCommerce-compatible per-line and subtotal checkout tax rounding.
- 3bbd689: Enforce one-per-order product inventory policy in cart and checkout operations.
- 47c4e8f: Add durable merchant email notifications for permitted managed-stock backorders and expose the setting in the generated starter admin.
- 04dee28: Add private merchant catalog ordering and use it as the default storefront sort.
- e1a4b94: Allow stores to disable product star ratings or make them optional while preserving server-side review validation and unrated review display.
- dd44a57: Add an authorized, idempotent Stripe refund operation for single-store orders.
- 2cf76b4: Add an optional CMS admin input for assigning published tax classes to products and tax-rate rows by their canonical slug. Keep the published catalog starter compatible with its pinned core while the checkout starter opts into the new renderer.
- 00143f5: Send retryable customer confirmations for paid and zero-total single-store orders.
- 7f93297: Recalculate tax-inclusive catalog prices from the store tax location to the shopper destination.
- a8a21a8: Send private, retryable customer notices for managed backorders configured to notify shoppers, and document the supported starter behavior.
- 68dec74: Add private product-level backorder defaults with per-variant inheritance and overrides.
- 7e388f6: Add staff controls for verified-purchase review eligibility and verified-owner labels.
- b7b2e55: Support tax-adjusted catalog and cart price displays without changing checkout quote totals.

### Patch Changes

- ea0f31e: Support coupon rules that reject carts containing an active scheduled sale item.
- bf64ccb: Add server-derived item, shipping, fee, and tax allocations to authorized single-store refunds.
- 53b15c1: Account for active stock holds from other checkouts when showing notify-backorder notices in carts and checkout quotes.
- bb76091: Display approved product reviews and let eligible shoppers submit feedback from the starter storefront.
- 5b0c051: Add verified-purchase product review submissions with private authorship and pending moderation.
- 9faf836: Support WooCommerce-style virtual shipping flags for simple products and variations, and omit shipping for virtual-only checkout.
- 8f8f234: Support staff-managed WooCommerce-style catalog visibility for published products.
- 4b0041e: Clarify the implemented shipping tax-class policy and cover WooCommerce's standard-class priority when a cart contains mixed tax classes.

## 0.1.0-alpha.13

### Minor Changes

- bf223d4: Add variant sale prices with store-timezone-aware schedules and server-side catalog and checkout repricing.

### Patch Changes

- ccc2c42: Align coupon expiry checks with WooCommerce's second-level timestamp boundary.
- 04f9036: Add a targeted public product lookup so storefronts can load product and cart details without reading the entire catalog.

## 0.1.0-alpha.12

### Minor Changes

- 5f3c242: Add a private store setting to enable or disable coupon codes.
- b767463: Support private WooCommerce-compatible allowed billing emails on coupons and reject mismatches before hosted checkout starts.
- 3eb719a: Add configured fixed-cost local pickup methods to checkout quotes.
- 710351b: Include eligible free-shipping methods in server-priced checkout quote discovery.
- 50a6bef: Load the store shipping-tax class policy from private CMS settings and pass it to checkout pricing with quote invalidation when that policy changes.
- 449f8c3: Support WooCommerce-compatible item limits for percentage and fixed-product coupons.
- 6539e02: Support private shipping-method tax status in trusted checkout pricing.
- da234d0: Support private independent and sequential coupon calculation policies with WooCommerce-compatible ordering.
- 12ef781: Reject checkout tax breakdowns that charge shipping tax under a class different from the server-resolved store policy or when no inherited class applies.

### Patch Changes

- f10a51e: Support continent-based shipping zone locations using the WooCommerce 11.3.2 country mapping.
- c3e66f9: Apply the upstream CMS content theme fix while it is under review.
- 4d3967d: Support ordered coupon stacking and WooCommerce-style individual-use coupons.
- 6ca6506: Support private product weights and flat-rate weight formulas.
- 4be990d: Match WooCommerce 11.3.2 percentage coupon remainder rounding and price-ordered discount allocation.

## 0.1.0-alpha.11

### Patch Changes

- 2b9d933: Improve package README navigation and clarify installation and configuration guidance.

## 0.1.0-alpha.10

### Minor Changes

- ef4843e: Support bounded WooCommerce-style quantity, merchandise-cost, and percentage flat-rate formulas in saved shipping methods, with server-derived checkout evaluation and explicit unsupported outcomes.

### Patch Changes

- 6f95e23: Accept WooCommerce comma decimal separators in flat-rate cost formulas.

### Patch Changes

- 6f95e23: Accept WooCommerce comma decimal separators in flat-rate cost formulas.
- a08ce6a: Fix the existing-host installation command in the package README.

## 0.1.0-alpha.9

### Minor Changes

- 3906e12: Add private CMS shipping-zone locations and a server-side country, region, and postcode resolver.
- 5a4a838: Add product and variant shipping-class assignment and reprice fixed flat rates by distinct class.
- 5488c39: Compose tax-inclusive product prices in checkout quotes while keeping included tax out of the charge twice.
- 96f8145: Compose validated coupon discounts, matched tax rates, product tax status, and shipping tax into a line-level checkout tax result for exclusive-price checkouts.
- d79d70e: Persist validated checkout tax allocations by line and rate in the accepted quote and paid order pricing snapshot.
- bfb5147: Persist owner-scoped shipping method selection and revalidate destination and configured flat-rate pricing before checkout.

### Patch Changes

- 7c2819c: Add saved flat-rate shipping costs with explicit currency and validate the selected amount against its enabled method and destination zone during checkout.
- c5f8dd6: Load enabled saved shipping methods for a resolved zone in configured order.
- b27aa34: Load saved private shipping-zone settings regardless of editorial publication state.
- 179d339: Add a private, owner-scoped checkout destination to shopper carts and expose it to trusted checkout adjustment resolvers.

## 0.1.0-alpha.8

### Minor Changes

- dcda2a0: Expose validated, server-derived product tax status and class to trusted checkout adjustment callbacks.
- 0eb4df4: Add a staff-managed additional tax-class catalog and reject checkout products that reference an unconfigured class.

### Patch Changes

- 62265b0: Improve npm-facing package descriptions and setup guidance.

## 0.1.0-alpha.7

### Patch Changes

- a262c40: Add destination-based tax rate selection for already-loaded trusted rate candidates.
- fe6fe27: Persist validated tax-class, location, priority, compounding, and shipping eligibility fields for tax-rate configuration.
- a85d374: Load validated published CMS tax-rate records into destination matcher candidates.

## 0.1.0-alpha.6

### Minor Changes

- 59e4b36: Publish the experimental multi-vendor payment APIs in a compatible alpha set. Marketplace payment and seller capabilities remain gated by account-specific provider evidence.

### Patch Changes

- 313538c: Add a single-rate tax arithmetic helper for line prices in integer minor units.
- f27ecda: Add inclusive and exclusive arithmetic for multiple regular tax rates on one line.
- abe9de3: Run payment event, inventory, marketplace refund, fulfillment, and seller transfer race checks against PostgreSQL in CI.
- 903294d: Add inclusive and exclusive line arithmetic for ordered regular and compound tax rates.

## 0.1.0-alpha.5

### Minor Changes

- ac0dd91: Enforce global and per-shopper coupon usage limits across active checkout holds and paid orders.
- 1190722: Validate zero-amount free-shipping coupons and configured free-method requirements during checkout quote and confirmation.

## 0.1.0-alpha.4

### Minor Changes

- 7d5ae81: Add inclusive coupon spend limits against the current merchandise subtotal.
- 50bd4b9: Add published product tag listing and catalog filtering.
- 17ad136: Add safe external product catalog actions and prevent local checkout of external items.
- b38dd97: Add an ordered grouped-product catalog projection and prevent grouped parent variants from being purchased.
- de458dd: Redact raw variant fields from generic public CMS reads; use the catalog projection for shopper-visible variant data. Published variant IDs remain visible under the pinned CMS public-read behavior.
  
  Update the quantity-rule extension to resolve public variants safely when raw fields are protected. The core and extension releases must be coordinated for stores using the public quantity-rule operation.
- 7bd21fd: Add private percent, fixed-product, and fixed-cart coupons to the checkout quote flow, with server-side validation, order pricing snapshots, and starter review controls.
- 35c8a1c: Add product and category targeting to checkout coupons and align fixed-cart allocation with WooCommerce's per-quantity distribution.

### Patch Changes

- 8feedbe: Internal cleanup for CMS-aligned hygiene gates and pre-push intensity; no intentional public API change.

## 0.1.0-alpha.3

### Minor Changes

- 27ed4ab: Add CMS product categories and public catalog category filtering, including published descendants.
- 601ae80: Add stable title ordering and pagination for the public catalog.
- fa375bc: Add published catalog search by product title, description, and active variant SKU, and expose it in generated storefronts.

## 0.1.0-alpha.2

### Minor Changes

- a38980c: Add server-priced multi-seller checkout, provider-scoped payment operations, seller onboarding,
  fulfillment payouts, refund coordination, and recovery workflows. Keep Paystack split and Flutterwave
  v4 transfer capabilities gated on verified provider account evidence.

## 0.1.0-alpha.1

### Minor Changes

- dd1949c: Add optional product and variant quantity rules, with checkout validation and
  transaction coordination for concurrent rule changes.
- c7094f3: Add private shopper carts, server-priced Stripe checkout, stock reservations,
  payment settlement and recovery. Support variants with untracked inventory and
  an explicit availability status.
