# M02 product gallery previews

The [WooCommerce 11.4.1 Open Graph source](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/src/Internal/StructuredData/ProductOpenGraphTags.php)
includes the primary image and up to five additional unique gallery images.
The comparison was checked on 2026-12-26.

The native CMS product editor exposes an ordered array of image fields.
The product detail projection includes those images, and the starter emits
up to six unique HTTP or HTTPS image URLs with alternative text. URLs with
credentials and unsupported schemes are omitted. The React head metadata
component preserves repeated Open Graph properties, which the router's route
metadata API otherwise deduplicates.

Local [catalog tests](../../packages/core/tests/catalog-browse.test.ts) and
[preview tests](../../packages/starter/tests/product-social-preview.test.ts)
cover order, unsafe URLs, duplicates, limits and server rendering. A built
starter with an isolated CMS database returned three image tags in the
document head for a published product with two gallery images. Independent
host and released-artifact verification remain open. Image dimensions,
alternative text per asset and media-source metadata are not covered.
