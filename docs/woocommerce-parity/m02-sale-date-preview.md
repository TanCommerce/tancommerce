# M02 product sale-date previews

WooCommerce 11.4.1's [tagged Open Graph implementation](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/src/Internal/StructuredData/ProductOpenGraphTags.php)
emits sale start and end tags for an on-sale product when those dates exist.
The [developer advisory](https://developer.woocommerce.com/2026/12/01/woocommerce-11-4-pre-release/)
provides the broader release context. The comparison was checked on 2026-12-26.

TanCommerce's catalog projects active sale boundaries for a published variant
as UTC timestamps. Store-local start dates map to midnight and inclusive end
dates to the last second of the store-local day. The starter emits the
`product:sale_price_dates` and `og:price` date tags only for a single simple
product with available displayed price metadata. Missing or invalid boundaries
are omitted. The existing tax presentation retains the boundaries.

The [sale pricing tests](../../packages/core/tests/sale-pricing.test.ts) cover
catalog projection, expiry, store time zones and daylight-saving transitions.
The [preview tests](../../packages/starter/tests/product-social-preview.test.ts)
cover tag names and values. These are local acceptance checks. Independent host
and released-artifact verification remain open. Gallery, brand, variable-product
and external-product metadata remain outside this increment.
