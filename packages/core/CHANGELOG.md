# tancommerce

## 0.18.1

### Patch Changes

- 4258333: Add a staff-authorized customer spend report grouped by saved order email and currency, plus the starter admin screen.
- f3d5512: Enable first-party Stripe Checkout for eligible existing unpaid orders.

## 0.18.0

### Minor Changes

- aba8f02: Add staff product-taxonomy bulk editing and searchable variation selection in the starter catalog and bundle editor. The server operation enforces staff access and published-product visibility, and the variation search remains distinct from WooCommerce REST API compatibility.
- 2ec35b8: Add an owner-authorized hosted payment operation for eligible existing unpaid orders and expose it from the starter account order page.
- 0a04007: Record independently authorized historical amount-only refunds for captured orders with exclusive fee taxes and supported shipping, coupon and tax adjustments without moving money or restoring stock.
- bf1181d: Record independently authorized historical amount-only refunds for orders with untaxed fees and optional untaxed shipping. Reconcile stored fee evidence without moving money or restoring stock.
- b9a1a3b: Add host-authorized preview and reversible CMS trash for eligible unpaid orders under the configured retention policy. Linked checkout attempts and orders with financial or fulfillment evidence remain protected.
- b2ee0b1: Attribute recorded product-item refunds to their refund event date in product and category sales reports, including daily and hourly totals. Refund rows can be negative and do not increase order counts. Reports remain incomplete when refund allocation or a trustworthy event timestamp is unavailable.
- 463d659: Add a separate registration privacy notice with staff settings, public read access and store setup transfer. The host remains responsible for registration and consent.
- 868b8dc: Allow authorized unpaid order retention trash when a same-store checkout has a released reservation and no provider or settlement evidence. Preserve the checkout and bind its state to the preview.

### Patch Changes

- 1af6095: Add product-row SKU display, sorting, and CSV values to the product sales report.
- 699f9b0: Make most-stocked report ordering deterministic across equal inventory quantities and storage batches.
- 699f9b0: Identify analytics-report order discovery so hosts can apply imported-order inclusion policy consistently across reports.
- 699f9b0: Add privacy-preserving distinct checkout email counts to the staff customer orders report.

## 0.17.0

### Minor Changes

- c9e69b1: Support independently authorized historical orders with exclusive fee taxes and shipping, product taxes or coupon adjustments. Preserve each tax allocation and require a separate combined authorization for captured and unpaid imports.

### Patch Changes

- 626f92e: Support independently authorized positive untaxed fees in historical paid and unpaid order imports.
- 809086e: Allow hosts to authorize captured historical orders with untaxed shipping and verified coupon or exclusive line-tax allocations, including independently verified amount-only refunds.
- e06a415: Support separately authorized untaxed fees and shipping together in historical paid and unpaid order imports.
- af6a6fc: Preserve independently authorized exclusive historical fee taxes in paid and unpaid order imports and tax reports.
- cac502d: Preserve independently authorized historical shipping tax allocations in paid and unpaid imports and expose them in staff migration evidence.
- f215c79: Add a separately authorized import operation for unpaid historical orders with untaxed shipping and verified coupon or exclusive line-tax allocations.

## 0.16.3

### Patch Changes

- 15aef63: Include verified simple product identities in staff CSV exports for mixed-catalog migration reconciliation.

## 0.16.2

### Patch Changes

- f9f0b5b: Preserve and reconcile recommendations between variable products in reviewed WooCommerce catalog imports, including cyclic links and safe retries.
- 1621211: Support reviewed recommendations between simple and variable products in WooCommerce catalog imports and CSV exports.

## 0.16.1

### Patch Changes

- 943988c: Convert reviewed variable product measurements into store units and validate published shipping class bindings during staff imports.
- e031818: Support reviewed public CMS media paths in staff variable catalog imports and verify them on retry.
- 7ef9736: Validate and import reviewed published category and tag identities for variable products.

## 0.16.0

### Minor Changes

- 4dd61b0: Add staff CLI transfers for tax classes, tax-rate CSV and coupon policy with reviewed inputs and guarded apply.

### Patch Changes

- bbab6eb: Reject product CSV weight conversions that would silently round a positive weight to zero.
- 6ff4b41: Preserve unaffected digital download access after reconciled, attributed partial refunds and deny fully refunded variants.
- e1a0cf5: Reject ambiguous or unpublished category paths and tags during product CSV import.
- 2e1215f: Support reviewed public CMS media paths in product CSV imports and exports.
- 38d8dc7: Allow product CSV imports to require a matching store time zone for sale dates.
- 3421300: Require a unique published shipping class when importing product CSV rows.

## 0.15.0

### Minor Changes

- 034c69a: Add opt-in bundle cart operations with server-side pricing, whole-bundle
  quantity changes, private component visibility and checkout validation.
- ff8e083: Add an atomic cart bundle edit operation with current merchant authorization, and support opt-in Product Bundles editing in the workspace starter.
- 30fe32c: Add confirmed single and bulk order download permission regeneration. Preserve existing usage, expiry and revocations, and report ineligible orders independently.
- 5636b0a: Include bounded external-product rows in staff CSV exports, with destination validation and explicit SKU and media omissions.
- 5636b0a: Export ordered grouped-product child SKUs in staff product CSV downloads, reporting unrepresentable relationships.
- 7c7b74d: Add staff-authorized private vendor and product notes with red flag resolution and redacted marketplace audit events.
- 946eff4: Import external and grouped products by stable SKU, including validated destinations and ordered child links.
- 6318896: Queue staff-requested order details emails for confirmed single-store orders, with recipient validation and request deduplication.
- 5636b0a: Import and export numeric GTIN values for simple products while preserving leading zeros and validating supported formats.
- 5636b0a: Warn and preserve a product CSV relationship field when a linked SKU is missing. Show warnings in the starter preview and import results.
- d17a575: Add staff-managed product customs fields with validated CSV and mapped WooCommerce migration support.
- 41e567f: Add featured-product filtering and short descriptions to the catalog, product CSV workflows, and WooCommerce migration.
- f917e3c: Preview and apply SKU-matched MPN updates to existing products and variations from CSV. Preserve MPN text and reject stale or ambiguous matches.
- 1b4b9d3: Support private product purchase notes in CSV migration, confirmed-order emails and owned account order details.
- cd38888: Make shopper product lists opt in with `shopperLists: true`. Hosts that use
  the list operations must enable this option when upgrading. Save for Later
  remains independently configurable.
- af161b6: Add a staff-session CLI for exporting, previewing and applying revision-checked store setup bundles and guarded shipping setup transfers.
- 7f0470b: Round-trip registered quantity metadata for variable products and variations through CSV export and mapped catalog import.
- 1274fc8: Preserve numeric variation GTINs in variable CSV exports and mapped catalog imports, rejecting duplicate identifiers.
- c90109d: Support fixed vendor earnings in trusted marketplace policies, checkout allocations and refund recovery.
- f6abac9: Add staff-authorized, paginated product note summaries for marketplace vendors.
- 891ff8a: Allow account wishlist selections to move into the cart atomically after validation.

### Patch Changes

- 6b1dd09: Support privately staged Product Add-Ons uploads with owner-scoped checkout validation and authorized order retrieval.
- 5294c66: Add a staff-authorized bulk order-details email operation with per-order retry IDs.
- 52876b5: Support trusted configured-line shipping projections for assembled and individually shipped bundle components.
- 705a84c: Allow bundle integrations to preserve validated wildcard variation attributes in cart and checkout.
- f51296f: Pass checkout destinations to validation extensions and require server-resolved
  tax-inclusive merchandise values for Min/Max order-value limits. Hosts using
  value limits must configure the new resolver.
- 7e2ef52: Expose the staff order profit report in the starter and preserve independently known costs when sales snapshots are missing.
- 90b2eec: Support host-verified POS shopper identities for restricted coupons and shared online usage limits.
- 680cd18: Support authorized POS custom amounts with server-resolved tax, quote verification and cash receipts.
- e7087f7: Allow verified joint tax allocations for POS custom amounts and host fees.
- 40df18a: Expose authorized POS variation choices and recheck selected variation precedence before cash sales.
- 3e3434a: Support non-downloadable virtual products and variations in POS sales, and exclude downloadable products from POS lookup.
- b2b9507: Return per-review moderation outcomes alongside the existing updated and skipped counts.
- f7572e9: Add a revisioned store tax switch and honor it in checkout and catalog price presentation. Existing stores retain their enabled behavior until staff change the setting.
- 2632d3d: Record host-authorized Stripe seller recovery using a verified transfer reversal. The server operation performs read-only provider verification and preserves manual review when evidence is unavailable.
- c427114: Add staff-only preview and atomic updates for existing variation prices and tracked stock by SKU and parent SKU.
- 976ef9d: Add an opt-in per-unit download limit for products and variations. Checkout and staff regeneration apply the purchased quantity while retaining existing per-file limits by default.

## 0.14.0

### Minor Changes

- 6b523bb: Add a bounded staff operation to cancel individually authorized unpaid offline orders with per-order outcomes.
- 393b066: Add opt-in, redacted CMS handler status and scoped handler re-enablement operations.
- 1160186: Add opt-in signed product and coupon lifecycle webhooks with per-subscription delivery checkpoints.
- b94c926: Support merchant-defined default variation choices in the catalog and variable catalog migration.
- 34f0896: Checkpoint order webhook deliveries independently and provide an optional DNS-pinned HTTPS transport for Node hosts. Audit callbacks receive a stable attempt number.
- 9ca6320: Support separately authorized historical amount-only refunds on captured orders with exclusive line tax or a non-shipping coupon.
- d1102c9: Add opt-in, staff-managed webhook subscriptions with host-owned secret references and resource authorization.
- 17d6b23: Add opt-in private background order CSV exports with staff revalidation, per-order download authorization and emailed links.
- 2de7a3f: Add host-authorized, policy-based redaction of current checkout contact fields
  for eligible fulfilled or refunded single-store orders.
- 00c0aed: Allow authorized order detail views to opt in to validated extension descriptions, and show purchased product add-on selections in the starter.
- e1a4e1b: Add authorized order-line CSV exports for current and filtered order lists, excluding customer data and costs.
- e582f05: Persist and restore selected wishlist variations with ownership and catalog validation.
- a30c483: Add opt-in private CMS customer records and signed customer lifecycle webhooks. Customer records remain unpublished and host identity mapping is required.
- 2900903: Add CMS-managed product add-on groups and server-side selection and price
  resolution contracts with server-validated cart and checkout pricing.
- e7baa1d: Expose server-side catalog selection for commerce integrations and reject direct
  purchase or catalog listing of bundle parents until bundle checkout is supported.
- c89c1e8: Add opt-in, account-only Save for Later with transactional cart moves and current catalog validation.
- 5a3fb69: Add an atomic cart operation for selected saved simple products.
- 77cb460: Add an atomic saved-product cart operation for mixed simple products and selected variations.
- 9ea1932: Allow signed-in shoppers to add a selected variation from a saved product list.
- 193cee1: Support shared product stock across variations, including checkout allocation, restoration, reports and stock notifications.
- 2338800: Add staff-authorized, previewable shipping zone and built-in method transfer with explicit shipping-class mapping and idempotent imports.
- 3f9bf06: Add versioned, previewable store settings export and atomic import with staff authorization and revision checks.
- 81a3b47: Preserve visible descriptive attributes on variable catalog imports and display
  them separately from variation choices on the starter product page.
- 341f47a: Preserve product and variation low-stock thresholds in the variable catalog import and reconciliation workflow.
- dd2c65a: Preserve and search variable product parent SKUs during mapped WooCommerce
  catalog imports, with conflict checks against existing products and variations.
- c5619e8: Add a staff-only bounded variable-product CSV export for WooCommerce migration, reporting unsupported products without partial rows.
- a619359: Import and reconcile whole-day WooCommerce variation sale schedules when
  source and target store time zones match.
- 844d633: Add variation images and ordered galleries to product detail catalog responses.

### Patch Changes

- 8d15a4f: Snapshot purchased add-on field and option labels for order administration, while
  rederiving labels on the server during repricing. Accept the full field label
  length in the staff order description contract.
- 30f4ccc: Add a staff-only catalog integrity report for SKU and product relationship issues, with previewed unpublishing of selected orphan variants.
- 08ee245: Import and reconcile explicitly parent-managed WooCommerce variation stock alongside independently managed variations.
- 426cd75: Add host-authorized server functions to preview and clear current shopper saved lists, saved cart items and native shipping addresses.
- c774920: Add staff operations to export, preview and import additional tax classes.
- ee7438c: Share the product CSV tokenizer with the WooCommerce variable catalog migration planner.
- 1f9224d: Preserve variation manufacturer part numbers in mapped WooCommerce catalog imports and reconciliation.

## 0.13.0

### Minor Changes

- ac5bbcf: Support host-authorized historical amount-only refunds on captured orders with one untaxed shipping charge, and expose shipping evidence for reconciliation.

## 0.12.0

### Minor Changes

- 5461de1: Add an optional GudLetter newsletter adapter for the authenticated subscriptions and contacts APIs and the public form signup flow.
- 8ea8881: Add opt-in retry-safe tax-rate CSV imports. Identical CSV text reuses the imported rows and reports unchanged counts. Changed or deleted imported rates cause a conflict. Retry-safe imports require atomic storage and collection locks.

### Patch Changes

- 8ea8881: Add an opt-in, host-authorized importer for unpaid historical account orders with private shopper history and export.
- 607b60c: Add an opt-in historical order importer for one verified coupon and its line allocations.
- 607b60c: Add an opt-in historical order importer for jointly verified coupon and exclusive tax allocations.
- 8ea8881: Add an opt-in, host-authorized importer for unpaid historical guest orders.
- 7752b53: Support independently authorized historical coupons on fully captured orders, including exclusive tax allocations.
- e189000: Add an opt-in staff importer for independently verified, fully captured historical orders, including a separately authorized untaxed shipping charge.
- 7752b53: Support separately authorized exclusive line-tax allocations when importing fully captured historical orders.
- 37a8e64: Import one independently verified amount-only historical refund on an unadjusted captured order without issuing a refund.
- 8ea8881: Add an opt-in historical order importer for a single verified untaxed shipping charge.
- 8ea8881: Add an opt-in historical order importer for verified exclusive line-tax allocations.
- eaff3f3: Allow npm to install TanCommerce and both provider adapters while the unpublished TanStack CMS core peer is absent. The host still needs a compatible CMS core before using the TanCommerce runtime.
- 8ea8881: Expose host-authorized order financial evidence for bounded migration comparisons.
- 8ea8881: Add a staff-authorized variable catalog import with preview, mapped attribute validation, atomic writes and safe retries.

## 0.11.0

### Minor Changes

- 47d1c87: List digital downloads across the signed-in shopper's orders using the same entitlement checks as the per-order view. The starter adds a downloads page linked from order history.
- a50b3e1: Add opt-in, staff-authorized marketplace seller invitations through the host mail adapter. Invitations point to the host's authenticated seller portal.
- 8b28eb3: Allow shipping zones to restrict delivery to configured cities or districts. City rules are combined with location and postcode rules using the existing merchant-configured zone order.
- e9d685f: Expose city and district suggestions for the checkout destination without returning private shipping zone documents. The starter offers these suggestions alongside manual city entry.
- 823239d: Allow signed-in shoppers to switch to host-approved Stripe prices for their existing subscription.
- 4be6aea: Let guests retrieve purchased files from a verified order recovery session, using the same private delivery checks and download limits as signed-in shoppers.
- 2314c8e: Include confirmed single-store refund history in authorized order detail so staff can review separate refunds, methods, reasons, and recorded dates.
- 29ed906: Let marketplace hosts notify sellers by email when verified paid orders are ready for fulfillment.
- 10fdc29: Show canceled Stripe subscriptions in the signed-in shopper's subscription history.
- 459ce64: Add a shopper-owned cart currency operation that reprices existing items from merchant-authored prices and uses the selection in checkout quotes. Clear the shipping selection so the shopper can choose a rate in the new currency.
- 438959b: Let hosts opt in to immediate cancellation for their shoppers' Stripe subscriptions.
- 3de7661: Add a host-configured newsletter signup handler with explicit consent, JSON and native form support, and an injectable subscription provider.
- acc1fc0: Let shoppers choose an optional automatic resume date when pausing Stripe payment collection.
- 62a836d: Paginate current and canceled Stripe subscriptions in the shopper account. Continuation cursors are scoped to the shopper, Stripe customer and account, and selected history view.
- 6c42e46: Reconcile confirmed Stripe refunds against verified subscription invoices when payment attribution is unambiguous.
- ab8d8bc: Allow hosts to notify sellers after Stripe confirms their marketplace transfer capability.
- 67485b4: Add Stripe Tax transaction recording for previously calculated and verified paid orders, with calculation revalidation and a stable reference for retries.
- c1b1ff4: Add an opt-in, CMS-backed shipping address book with multiple addresses and a selectable default for signed-in shoppers. The existing single-address API projects the default shipping address for existing hosts that enable the book.
- bfdb9f5: Show recent Stripe invoice history on the signed-in shopper's subscription page.
- 693aa25: Allow staff order lists to filter by store-local placement dates and currency-specific totals.
- 693aa25: Filter staff order listings by payment status and sales channel, including legacy online orders.
- b27bf11: Allow publishing staff to schedule or undo Stripe subscription cancellation at period end, with attribution on the provider update.
- b27bf11: Add an opt-in immediate Stripe cancellation action for publishing staff.
- b27bf11: Allow authorized staff to inspect finalized subscription invoices and confirmed Stripe refunds without exposing hosted invoice links.
- 9167fb2: Display authorized Stripe order dispute evidence and response deadlines in staff order detail.
- b27bf11: Allow publishing staff to pause Stripe payment collection and resume TanCommerce-managed pauses.
- b27bf11: Add a staff-only Stripe subscription list with status filters and pagination for verified store signups.
- 14aafcb: Let shoppers browse older invoices on their Stripe subscription. Validate the page cursor against the signed-in customer's bound subscription before requesting older records.
- 4354f3c: Allow marketplaces to email the verified seller when Stripe marks a connected-account payout paid. Queue the notice with the payout update and use a stable delivery key for mail adapters that support idempotency.
- 5d9a0b4: Add a server-side Stripe Tax calculation API for exclusive taxes on already-discounted line amounts and shipping. Verify the Stripe account, mode, currency, calculation expiry, and total before returning the result.
- 3639a4b: Allow sandbox checkout hosts to opt into exclusive Stripe Tax. Reprice at confirmation, retain the calculation privately, and bind the reviewed total to Stripe payment and tax settlement.
- 3639a4b: Retain verified Stripe Tax item and shipping allocations in checkout pricing snapshots so component refunds can use the original net and tax amounts.
- 3639a4b: Add Stripe Tax reversal recording for verified full and amount-only partial Stripe refunds, using a stable idempotency reference for each refund.
- 3639a4b: Reverse item and shipping refunds against their matching original Stripe Tax transaction components, preserving the locally recorded net and tax amounts. Flag unmatched allocations for reconciliation.
- dfe7590: Allow merchants to publish additional currency prices for catalog variants. The default catalog and checkout continue to use the variant's primary price.
- 6c13395: Add UCP capability version intersection and extension pruning for host-validated profiles.
- 661fa22: Add a checked UCP cart response projection for server-priced quotes.
- 1d68bfc: Add revision-checked server-priced item replacement for host-authorized UCP carts.
- d8d11ef: Add a checked store-only UCP checkout handoff response projection.
- 5da6cbb: Add private owner-bound UCP checkout handoff sessions with expiry and cancellation.
- 1d7409d: Add an opt-in UCP REST discovery profile builder for host-verified capabilities.
- 4222f0d: Add a private durable UCP mutation replay primitive for authenticated host integrations.
- b043c62: Support Japanese yen prices in the catalog and checkout. Product CSV, storefront price filters and metadata, and point-of-sale receipt amounts use whole yen.

### Patch Changes

- 5ba3bef: Require provider onboarding evidence to match the payout country on the approved seller application when the approval gate is enabled.
- 18faedb: Add staff bulk review decisions with per-review revision checks and storefront publication tied to approval.
- ca8ae31: Use each product CSV row's currency to interpret and serialize price and cost amounts. Preserve exact minor-unit amounts through the safe integer limit.
- 3639a4b: Queue Stripe Tax reversal recording alongside successful Stripe checkout refunds. Keep provider reversal IDs and reconciliation references on the private checkout attempt.
- caf7210: Queue tax recording with verified Stripe checkout settlement when a confirmed attempt carries private Stripe Tax calculation evidence. Keep the recording result and reconciliation reference private.
- 7acb790: Settle inclusive marketplace prices at the verified destination gross and use those amounts for seller commission and partial refunds.
- 5ba3bef: Queue seller application receipts and decisions for the verified applicant through the configured mail adapter.
- 5ba3bef: Add private marketplace seller applications, scoped staff review, and an optional approval requirement for provider onboarding.
- 84ff7d2: Support opt-in marketplace merchandise coupons scoped to trusted seller-owned or platform-owned lines.
- 7acb790: Credit verified marketplace package shipping to its seller and track partial shipping refunds by package.
- 7acb790: Allow hosts to allocate verified marketplace merchandise and package tax to sellers, show the seller tax share, and recover refunded tax from the owning seller.
- ed567fb: Record when an order's payment was first confirmed in TanCommerce across hosted providers, cash POS, and offline receipts. Use the signed Stripe paid event time when available so delayed delivery does not shift a payment into a later reporting window.
- e863b58: Add a host-scoped seven- and thirty-day net order revenue report grouped by currency.
- a77dcd2: Expose the pending product review count to authorized staff and link the storefront review settings to the CMS review collection.
- 88f4e44: Include the full approved rating summary and star distribution alongside paginated product reviews.
- bc1eb28: Use each currency's standard minor-unit scale when formatting money and merchant-configured currency displays. Keep explicit scale overrides available for callers that use a different storage convention.
- dafa38e: Expose whether a billing address adapter is configured when the host enables the native shipping address book. The starter uses that capability to show applicable account address controls.
- fa5c341: Allow staff order previews to request the newest authorized orders by placement time.
- 59dd635: Support scheduled coupon activation with a staff-managed start time and server-side checkout validation.
- 5ba3bef: Add optional seller application websites and host-configured payout country validation for marketplace applications.
- 7acb790: Let marketplace hosts authorize seller self-service for creating, updating, and disabling seller-owned coupons.
- 5ba3bef: Allow host payout-country discovery for marketplace seller applications and recheck eligibility at submission.
- 7acb790: Support seller free-shipping coupons on verified marketplace packages without reducing another seller's shipping charge.
- 7acb790: Calculate settlement commission, seller shares, and refund recovery after seller-funded coupon discounts.
- 322ca48: Prefer the most specific shipping destination rule among zones with the same configured priority.
- 6c7d027: Persist provider checkout state outside enclosing CMS transactions while retaining optimistic revision guards.
- 693aa25: Save the confirmed checkout shipping location and show it in authorized staff order detail.
- 693aa25: Show the confirmed local pickup location, hours, and instructions in authorized staff order detail.
- 693aa25: Allow shoppers to add delivery street lines to a confirmed shipping destination and show them in authorized staff order detail.
- 18faedb: Add a staff-only paginated product review queue with server-side status, product, rating, buyer verification, and submission date filters.
- 1277687: Apply product and variant low-stock overrides in the inventory report using the same threshold policy as stock alert emails.
- 3ded7df: Reconcile Stripe Connect payouts against the associated connected account and retain private payout records independently of seller transfers.
- 985a5f7: Let hosts send merchant email alerts for Stripe order disputes when first observed.
- 985a5f7: Block new bookings and fulfillment for single-store Stripe orders whose collected balance was exhausted by a confirmed dispute loss.
- 985a5f7: Include confirmed Stripe dispute losses and reversals in order status report totals by currency.
- 985a5f7: Request Stripe retries for verified checkout disputes delivered before the order has settled.
- 985a5f7: Reflect confirmed Stripe dispute losses and reversals in the staff order balance and remaining Stripe refund capacity.
- 985a5f7: Account for confirmed Stripe Connect dispute losses and reversals in staff order totals and marketplace refund capacity.
- 985a5f7: Verify and record platform-collected Stripe Connect order disputes and support marketplace-scoped staff alerts.
- 0249e8c: Record verified Stripe dispute observations and evidence deadlines for captured single-store orders.
- b51d1de: Show staff the count and a private-data-free price preview of TanCommerce-owned past-due Stripe subscriptions.
- cf9f09f: Allow custom storefronts to start Stripe Payment Element sessions from a confirmed checkout using the normal payment settlement path.
- 83097e5: Allow hosts to offer Stripe subscription plan changes across billing intervals with immediate invoicing and a new renewal date.
- 83097e5: Let hosts enable Stripe-hosted payment recovery for pending subscription plan changes.
- c3bbcc5: Let hosts choose how Stripe invoices prorations for approved subscription plan changes.
- 83097e5: Preserve Stripe subscription quantities during approved plan changes and let hosts enable shopper quantity changes with a configured limit.
- 985a5f7: Record and alert on Stripe subscription renewal disputes after verifying their invoice and local billing association.
- 5ba3bef: Provide a Stripe Country Specs resolver for marketplace seller applications with a host-confirmed platform payout country list.
- 985a5f7: Verify disputes on initial Stripe subscription invoices and support account-scoped merchant signup dispute alerts.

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
