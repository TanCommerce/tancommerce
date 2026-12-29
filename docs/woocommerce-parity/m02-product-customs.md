# M02 product customs fields

WooCommerce 11.4.1 defines commodity code, country of origin and customs
description in its [product model](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/includes/abstracts/abstract-wc-product.php).
Its [validator](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/src/Internal/ProductCustoms/CustomsDataValidator.php)
and [country list](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/i18n/countries.php)
provide the validation reference. The [variation model](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/includes/class-wc-product-variation.php)
can inherit values in view context. The [CSV importer](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/includes/import/class-wc-product-csv-importer.php)
and [exporter](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/includes/export/class-wc-product-csv-exporter.php)
identify the corresponding columns.

The CMS exposes staff-only fields on products and variations. Commodity codes
retain leading zeroes and accept 6–14 ASCII digits with punctuation or spaces.
Countries use the reference list. Descriptions allow up to 35 Unicode code
points and reject markup, emoji and special symbols. CSV import validates the
whole batch before writing and leaves omitted columns unchanged. Export and
mapped Woo migration preserve raw values. Variation exports do not substitute
parent values.

## Evidence and limits

The [reference cases](../../scripts/woocommerce-parity/fixtures/woo-11.4.1-customs-validation.json)
were executed on 2026-12-29 against the unmodified PHP validator and country
list in an isolated PHP 8.3 container with minimal WordPress stubs. Source
SHA-256 values were `1cc448a4e2bd45103622a40fa624e948d457b729ba2ba932aefd98b729694618`
and `dc6f4956f59ea64eca724ebd80caee3fa96bd25dd51499569c59689dcb9f0e0d`.
To repeat, run `php scripts/woocommerce-parity/verify-customs-reference.php`
with the validator and country-list file paths as its two arguments. The
TypeScript tests compare against those executed cases.

Local tests cover staff CSV access, invalid input, preservation, export and
mapped migration. A Woo REST snapshot may expose inherited variation values
in view context. Obtain edit-context values from an authorized source when
raw inheritance must be preserved. This increment does not calculate duties,
create carrier declarations or establish checkout or released-host parity.
