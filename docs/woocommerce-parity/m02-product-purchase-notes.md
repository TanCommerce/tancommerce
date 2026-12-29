# M02 product purchase notes

The [WooCommerce 11.4.1 order details template](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/templates/order/order-details.php)
shows purchase notes for processing and completed orders. The
[email item template](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/templates/emails/email-order-items.php)
uses the product's purchase note when the email enables it. The
[product CSV guide](https://woocommerce.com/document/product-csv-importer-exporter/)
and [11.4.1 importer](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/includes/import/class-wc-product-csv-importer.php)
cover the purchase note column. Reviewed 2026-12-29.

The CMS product editor stores a staff-only note of up to 2,000 characters.
The public catalog omits it. Confirmed checkout emails and the owning account's
order detail read the current product note using the consumed server-side
checkout quote. Hidden items are excluded. Staff-requested order details and
completion emails use the same authorized source. Notes are escaped as text.

## Verification

- [Product purchase note tests](../../packages/core/tests/product-purchase-notes.test.ts)
  cover CSV import, export, preservation, clearing and length validation.
- [Confirmation tests](../../packages/core/tests/customer-order-confirmation.test.ts)
  cover delivery and HTML escaping after payment.
- [Shopper history tests](../../packages/core/tests/shopper-order-history.test.ts)
  cover ownership and private note isolation.
- [Variable migration tests](../../scripts/woocommerce-parity/migration-variable-csv.test.mjs)
  cover parent and variation notes.
- A disposable WooCommerce 11.4.1 installation imported the TanCommerce
  variable CSV and returned the expected parent purchase note. A second run
  imported a variation note but WooCommerce returned an empty stored variation
  note. TanCommerce preserves that field in its own mapped workflows and flags
  the Woo import limitation in export results. The Woo archive
  SHA-256 was `6070f03b539574e8f74e1fecbe46f310f8319bdc5b75e67f2c080c1f0834b478`.
  The isolated containers and network were removed.

## Limits

Variation notes override the parent when set. Obtain variation notes from an
authorized source that exposes them. WooCommerce 11.4.1 CSV import did not
persist the variation note in the reference run. Shortcode execution, rich HTML rendering, migrated
orders and guest recovery views remain outside this increment. Current product
notes can change after purchase. Independent host and released-artifact
verification remain open.
