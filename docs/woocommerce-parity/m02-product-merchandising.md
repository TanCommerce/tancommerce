# M02 featured products and short descriptions

The [WooCommerce product CSV guide](https://woocommerce.com/document/product-csv-importer-exporter/)
and [11.4.1 exporter](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/includes/export/class-wc-product-csv-exporter.php)
identify the featured and short-description columns. The
[11.4.1 importer](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/includes/import/class-wc-product-csv-importer.php)
maps them to the product. The comparison was checked on 2026-12-29.

TanCommerce stores both fields in the native CMS product collection. Published
catalog responses expose a short description when present and a true featured
flag when set. Catalog browsing can filter by featured status before pagination.
The starter uses the short description for cards and the product introduction,
and retains the full description on the detail page.

## Verification

- CMS tests in [product merchandising](../../packages/core/tests/product-merchandising.test.ts)
  cover import, export, omitted fields, clearing, invalid flags, and exclusion of
  unpublished products from featured results.
- [Variable CSV tests](../../packages/core/tests/variable-product-csv.test.ts)
  and [variable migration tests](../../scripts/woocommerce-parity/migration-variable-csv.test.mjs)
  cover parent fields. Variation-level merchandising values are rejected.
- [REST migration tests](../../packages/core/tests/migration-product-csv.test.mjs)
  and [reconciliation tests](../../packages/core/tests/product-reconciliation.test.mjs)
  cover mapped values and comparison.
- A disposable WordPress and MariaDB installation running WooCommerce 11.4.1
  imported a TanCommerce variable-product CSV. WooCommerce returned a featured
  variable product with the expected short and long descriptions. Its exporter
  encoded the short-description newline as expected. The downloaded WooCommerce
  archive SHA-256 was `6070f03b539574e8f74e1fecbe46f310f8319bdc5b75e67f2c080c1f0834b478`.
  The isolated containers and network were removed after verification.

## Limits

Descriptions are rendered as text by the starter. Rich HTML rendering and
sanitization require a host content policy. Featured status does not establish
a complete WooCommerce merchandising or block compatibility claim. Independent
host, released-artifact, and broader catalog acceptance remain open.
