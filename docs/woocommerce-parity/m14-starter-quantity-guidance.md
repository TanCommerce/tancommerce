# Min/Max product-page guidance

The [Min/Max Quantities guide](https://woocommerce.com/document/minmax-quantities/)
describes shopper quantity constraints. The 11.4.1 core baseline and the
selected extension candidate are recorded in the [extension listing](./extensions-current-listing.md).
The licensed extension artifact and independent inventory approval remain open.

The starter accepts optional `commercePlugins` and `validationExtensions`.
To enable Min/Max, pass `minMaxQuantityCms()` in the former and
`minMaxQuantity()` in the latter from `@tancommerce/min-max-quantity`.
The starter rejects configurations that supply only one, so rules cannot silently
run without validation. The host must install a compatible
extension version. The starter does not install it automatically.

Catalog listings, product pages, grouped products, the cart drawer and checkout
summaries show public item, combined-product and category limits. The starter
requests variants in batches of 100, including product pages with more than
100 variants. Missing or unavailable guidance is omitted. Older extensions
without the batch operation use the existing single-variant operation.
Checkout still applies the server-side validation extension to current rules.
Guidance does not authorize a purchase or change the quantity submitted.

The local CMS integration test registers the actual Min/Max plugin and
validation, seeds a private rule, and checks public guidance and disabled
configuration. The integration test also checks batch deduplication, private and
unknown variants, and input bounds. Starter tests cover batches beyond 100,
legacy fallback and grouped-product display. Run
`vp test --maxWorkers=2 packages/core/tests/starter-quantity-guidance.test.ts packages/starter/tests/quantity-guidance.test.ts packages/starter/tests/grouped-products.test.ts`
after building the workspace.

Browser verification, published-consumer verification and full extension parity
remain open. This display does not establish WooCommerce's undocumented
calculation semantics or independent extension approval.

The focused Min/Max integration suite also passed all 14 tests against a
disposable local PostgreSQL 17 server on 2026-12-28, including the checkout
serialization cases. This verifies the local database behavior only.

## Order limits in the cart and checkout

The cart drawer and checkout summary also show configured eligible item-count
and merchandise-value limits from the public `tancommerceGetOrderQuantityRule`
operation. Merchandise values use the configured currency and the TanCommerce
pre-coupon, pre-tax, pre-shipping and pre-fee basis. A different cart currency
shows the required currency. Excluded products may not count toward these limits.
The display does not calculate eligibility or replace checkout validation.

The CMS integration test checks order-rule retrieval and disabled configuration.
Starter tests cover currency formatting, missing or invalid responses, cart
rendering and checkout rendering. Browser and released-consumer verification
remain open.
