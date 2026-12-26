# M02 product brand previews

The [WooCommerce 11.4.1 Open Graph source](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/src/Internal/StructuredData/ProductOpenGraphTags.php)
emits product and Open Graph brand tags when exactly one brand is assigned.
The comparison was checked on 2026-12-26.

The product detail catalog resolves the existing CMS brand relation through
the public boundary. Only a single published brand is projected. The starter
strips markup from the name and emits `product:brand` and `og:brand`. Draft,
missing and multiple brands produce no brand tags. Catalog list responses
remain unchanged.

[Catalog tests](../../packages/core/tests/catalog-browse.test.ts) exercise
published and private brands with local CMS storage. The
[preview tests](../../packages/starter/tests/product-social-preview.test.ts)
exercise sanitization and tag output. Independent host and released-artifact
verification remain open. Gallery images remain outside this increment.
