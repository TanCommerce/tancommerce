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

Released-artifact verification of this change and full
extension parity remain open. This display does not establish WooCommerce's undocumented
calculation semantics or independent extension approval.

The focused Min/Max integration suite also passed all 14 tests against a
disposable local PostgreSQL 17 server on 2026-12-28, including the checkout
serialization cases. This verifies the local database behavior only.

## Order limits in the cart and checkout

The cart drawer and checkout summary also show configured eligible item-count
and merchandise-value limits from the public `tancommerceGetOrderQuantityRule`
operation. Merchandise values use the configured currency and the server-resolved
tax-inclusive, pre-coupon basis, excluding shipping and fees. Configure the
[CMS tax resolver](./m14-minmax-tax-basis.md) for order-value validation. A different cart currency
shows the required currency. Excluded products may not count toward these limits.
The display does not calculate eligibility or replace checkout validation.

The CMS integration test checks order-rule retrieval and disabled configuration.
Starter tests cover currency formatting, missing or invalid responses, cart
rendering and checkout rendering.

On 2026-12-28, a local production-built starter with a temporary CMS fixture
and a shopper-session secret was checked in Chromium. The product page showed
the item limits, and adding four items showed the configured item-count and
USD 50.00 merchandise limits in both the cart drawer and checkout summary.
The fixture was removed and the starter rebuilt afterward. This verifies local
display and navigation only. Released-consumer verification remains open.

## Clean candidate consumer

On 2026-12-28, the locally packed `tancommerce@0.10.0` and
`@tancommerce/min-max-quantity@0.2.0` candidates passed the isolated consumer
suite with CMS revision `41e86d5baadbfb75f15354a5ce45a790b9bb54e6`.
The suite checked public batch guidance, private rule isolation, order-value
boundaries, currency mismatch and stale checkout confirmation. The candidate
archive SHA-256 values from this run were

- `tancommerce` `9f79c4bc91246c2eb21597c75d2584c71b6754635845c61952b5adf2053db62d`
- `@tancommerce/min-max-quantity` `8ce55568c192ca48086c45d37ee9b8a38baa41be537214c3d01e4d94b8ce16d2`

After `vp run build`, run
`node scripts/woocommerce-parity/verify-minmax-published-consumer.mjs --candidate`.
Without the flag the script checks the historical registry versions
`tancommerce@0.1.0` and `@tancommerce/min-max-quantity@0.1.0`.
The candidate run uses local archives and a source-built CMS peer. It does not
establish publication, registry-only installation or independent host acceptance.

## Effective category and variation guidance

Public guidance follows the same category precedence as checkout, including
assigned categories that are not publicly visible. Only published category
identifiers are returned. If a private category takes precedence, the public
category does not advertise a limit that checkout would ignore.

The starter distinguishes individual variation limits from combined product
limits even when their numbers match. It labels combined product category
bounds and category-wide quantity multiples separately. Category multiples
apply across eligible cart lines in that category.

The [CMS integration test](../../packages/core/tests/min-max-integration.test.ts)
checks private category precedence and combined bounds. The
[starter test](../../packages/starter/tests/quantity-guidance.test.ts) checks
the display of overlapping individual, combined and category limits.
Guidance remains advisory and may omit private rules.
