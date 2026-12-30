# @tancommerce/create

## 0.2.3

### Patch Changes

- 81f244b: Add catalog-assisted product bundle editing to the starter.
- 5e7120d: Keep private workspace bundle and add-on order descriptions out of generated
  storefront templates.
- 31f1bf9: Keep the private workspace Product Bundles integration out of generated
  storefront dependencies and preserve the standalone checkout template.
- 30fe32c: Add confirmed single and bulk order download permission regeneration. Preserve existing usage, expiry and revocations, and report ineligible orders independently.
- 6318896: Queue staff-requested order details emails for confirmed single-store orders, with recipient validation and request deduplication.
- f917e3c: Preview and apply SKU-matched MPN updates to existing products and variations from CSV. Preserve MPN text and reject stale or ambiguous matches.
- 02cd982: Align public category guidance with checkout precedence and distinguish combined limits from individual variation limits.

## 0.2.2

### Patch Changes

- b81354f: Keep optional workspace add-on dependencies out of standalone starter templates.

## 0.2.1

### Patch Changes

- 5461de1: Include an optional newsletter signup page and footer link in the checkout candidate template. Hosts inject the signup provider and admission policy.

## 0.2.0

### Minor Changes

- b5a874a: Add customer-bound Paystack subscription management links and Flutterwave v3 Payment Plan subscription readback and cancellation. Show their status and management controls in configured checkout storefronts.
- 23e963b: Add a Stripe-hosted customer portal for updating payment methods, viewing invoices, and cancelling subscriptions.

### Patch Changes

- a9215d6: Add staff-managed cart navigation after adding products to the starter cart.
- 25057cd: Add a staff-managed plain-text checkout privacy notice to the starter and core operations.
- 305e441: Add staff-managed storefront currency presentation settings and a reusable money formatter. Amounts and payment currencies are unchanged.
- 163dfd9: Preserve the Stripe subscription return path through host sign-in. Show signed-out shoppers a sign-in prompt and refresh subscription status while Stripe confirmation is pending.
- fa7804e: Add opt-in abandoned cart reminders with expiring single-use restore links, opt-out, and checkout repricing.
  The checkout generator also provides an empty start command and pins TanStack Start to the version tested with its Router.
- 664f59e: Add staff-managed commerce mail sender and reply-to settings for hosts using the mail identity adapter.
- c25e75d: Add a staff-managed CMS media placeholder for products without an image.
- 8d2d3e9: Add opt-in Relay and Fez checkout rates, mixed-package offers, paid-order shipment booking and tracking, standalone weight rates, and pickup details with optional cross-zone availability.
- 5efd3ed: Add CMS-managed store visibility settings, a server-side policy decision, and starter administration and request enforcement.
- 4b3247a: Allow starter hosts to register commerce extensions and display configured Min/Max quantity guidance on product pages.
- b58f928: Add staff-managed store weight-unit settings to the commerce admin and starter.

## 0.1.2

### Patch Changes

- 210cf30: Remove retired alpha install-tag guidance from the package READMEs.

## 0.1.1

### Patch Changes

- aa6b4fa: Allow the generated starter's catalog test to accept additive public variant fields.

## 0.1.0

### Minor Changes

- a4b5df5: Add a checkout starter option pinned to a compatible published TanCommerce alpha.
- 0bd0704: Introduce the TanCommerce storefront generator with catalog and checkout starters.
  
  Handle guest recovery links opened in an existing storefront tab and close CMS storage when the generated server shuts down.
- 17ad136: Add safe external product catalog actions and prevent local checkout of external items.
- 11a1f7d: Add a CMS product-editor input for private downloadable files, with staff-authorized uploads through the host media adapter. The checkout starter template targets the compatible core release.
- 0060bef: Add a published product tag filter to the checkout starter.
- 04dee28: Add private merchant catalog ordering and use it as the default storefront sort.

### Patch Changes

- c4c9914: Add a staff-authorized CSV export for recorded private-download events.
- d739182: Add exact internal order ID filtering to the staff downloads report and CSV export.
- dbebb26: Record private download authorizations and expose a staff downloads report in the starter.
- 7a7e767: Add the daily downloads report chart to generated checkout-starter guidance.
- 9ee7277: Add product-title search to the staff downloads report and CSV export.
- c5d5eb1: Add date and product-title sorting to the staff private-download report and CSV export.
- 7786b64: Link download report product and order rows to scoped staff reports.
- c0cb27c: Pin both generated starter profiles to the stable TanCommerce 0.x release.
- 54ad61c: Add private merchant out-of-stock threshold alerts alongside low-stock alerts in the checkout runtime and generated starter admin.
- 1781f70: Add category navigation to the checkout starter when the installed TanCommerce catalog supports published categories.
- fa375bc: Add published catalog search by product title, description, and active variant SKU, and expose it in generated storefronts.
- b472135: Pin the checkout template to the verified published TanCommerce alpha.2 after the alpha.1 checkout artifact failed the generated private-order read check.
- 2b9d933: Improve package README navigation and clarify installation and configuration guidance.
- 9dfa761: Send retryable customer notices when authorized staff completes eligible single-store orders.
- a6774d0: Generate the checkout starter against the planned TanCommerce alpha.14 release so offline-payment operations are available.
- 140760d: Add staff-managed low-stock alert settings and durable merchant email notifications for inventory threshold crossings. Include the updated checkout starter in the next creator release.
- a88bc68: Allow generated storefronts to resolve host-authenticated shopper identities and expose host-owned saved billing and shipping addresses.
- df99db5: Support store-managed backorders with checkout-safe stock allocation and order visibility in generated storefronts.
- 62265b0: Improve npm-facing package descriptions and setup guidance.
- 7e9a71c: Expose the host-owned Stripe Customer resolver in generated storefronts.
- 982bd1e: Add staff-managed positive stock hold durations and independent Stripe session expiry to checkout-enabled starters.
- 2dd17b0: Apply the configured out-of-stock threshold to tracked catalog, cart, and checkout availability.
- 215c31b: Add staff-configurable product and variant low-stock alert amount overrides with store-setting fallback.
- dde99a2: Add title ordering and page navigation to the checkout starter when the installed catalog supports browsing.
- 47c4e8f: Add durable merchant email notifications for permitted managed-stock backorders and expose the setting in the generated starter admin.
- 2cf76b4: Add an optional CMS admin input for assigning published tax classes to products and tax-rate rows by their canonical slug. Keep the published catalog starter compatible with its pinned core while the checkout starter opts into the new renderer.
- 8feedbe: Internal cleanup for CMS-aligned hygiene gates and pre-push intensity; no intentional public API change.
- 0bd0704: Enable automated alpha releases with npm trusted publishing.
- 00143f5: Send retryable customer confirmations for paid and zero-total single-store orders.
- a8a21a8: Send private, retryable customer notices for managed backorders configured to notify shoppers, and document the supported starter behavior.

## 0.1.0-alpha.8

### Patch Changes

- a88bc68: Allow generated storefronts to resolve host-authenticated shopper identities and expose host-owned saved billing and shipping addresses.
- 7e9a71c: Expose the host-owned Stripe Customer resolver in generated storefronts.

## 0.1.0-alpha.7

### Minor Changes

- 11a1f7d: Add a CMS product-editor input for private downloadable files, with staff-authorized uploads through the host media adapter. The checkout starter template targets the compatible core release.
- 04dee28: Add private merchant catalog ordering and use it as the default storefront sort.

### Patch Changes

- 54ad61c: Add private merchant out-of-stock threshold alerts alongside low-stock alerts in the checkout runtime and generated starter admin.
- 9dfa761: Send retryable customer notices when authorized staff completes eligible single-store orders.
- a6774d0: Generate the checkout starter against the planned TanCommerce alpha.14 release so offline-payment operations are available.
- 140760d: Add staff-managed low-stock alert settings and durable merchant email notifications for inventory threshold crossings. Include the updated checkout starter in the next creator release.
- df99db5: Support store-managed backorders with checkout-safe stock allocation and order visibility in generated storefronts.
- 982bd1e: Add staff-managed positive stock hold durations and independent Stripe session expiry to checkout-enabled starters.
- 2dd17b0: Apply the configured out-of-stock threshold to tracked catalog, cart, and checkout availability.
- 215c31b: Add staff-configurable product and variant low-stock alert amount overrides with store-setting fallback.
- 47c4e8f: Add durable merchant email notifications for permitted managed-stock backorders and expose the setting in the generated starter admin.
- 2cf76b4: Add an optional CMS admin input for assigning published tax classes to products and tax-rate rows by their canonical slug. Keep the published catalog starter compatible with its pinned core while the checkout starter opts into the new renderer.
- 00143f5: Send retryable customer confirmations for paid and zero-total single-store orders.
- a8a21a8: Send private, retryable customer notices for managed backorders configured to notify shoppers, and document the supported starter behavior.

## 0.1.0-alpha.6

### Patch Changes

- 2b9d933: Improve package README navigation and clarify installation and configuration guidance.

## 0.1.0-alpha.5

### Patch Changes

- 62265b0: Improve npm-facing package descriptions and setup guidance.

## 0.1.0-alpha.4

### Minor Changes

- 17ad136: Add safe external product catalog actions and prevent local checkout of external items.
- 0060bef: Add a published product tag filter to the checkout starter.

### Patch Changes

- dde99a2: Add title ordering and page navigation to the checkout starter when the installed catalog supports browsing.
- 8feedbe: Internal cleanup for CMS-aligned hygiene gates and pre-push intensity; no intentional public API change.

## 0.1.0-alpha.3

### Patch Changes

- 1781f70: Add category navigation to the checkout starter when the installed TanCommerce catalog supports published categories.
- fa375bc: Add published catalog search by product title, description, and active variant SKU, and expose it in generated storefronts.
- b472135: Pin the checkout template to the verified published TanCommerce alpha.2 after the alpha.1 checkout artifact failed the generated private-order read check.

## 0.1.0-alpha.2

### Minor Changes

- a4b5df5: Add a checkout starter option pinned to a compatible published TanCommerce alpha.

## 0.1.0-alpha.1

### Patch Changes

- 0bd0704: Enable automated alpha releases with npm trusted publishing.

## 0.1.0-alpha.0

### Minor Changes

- Introduce the TanCommerce storefront generator with catalog and checkout starters.

  Handle guest recovery links opened in an existing storefront tab and close CMS storage when the generated server shuts down.
