# Product CSV GTIN mapping

The simple-product CSV path maps WooCommerce 11.4.1's
`GTIN, UPC, EAN, or ISBN` column to the TanCommerce variant's `gtin` field.

| Scenario                                              | Expected result                              |
| ----------------------------------------------------- | -------------------------------------------- |
| A numeric GTIN has leading zeros                      | Import and export preserve its exact digits. |
| An update omits the column                            | The stored GTIN is preserved.                |
| An update supplies an empty cell                      | The stored GTIN is cleared.                  |
| A value has an unsupported length or contains letters | Import rejects the file without writing.     |

The supported formats are 8, 12, 13 and 14 numeric digits, matching the POS
catalog field. WooCommerce permits additional global identifier formats and
can match updates by global identifier. TanCommerce still requires a unique
SKU for this importer. Variation CSV and nonnumeric identifiers remain outside
this slice.

Local CMS integration tests exercise import, export, updates and rejection.
Host and released-artifact verification remain open.

[WooCommerce 11.4.1 importer](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/includes/import/class-wc-product-csv-importer.php)
and [CSV exporter](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/includes/export/class-wc-product-csv-exporter.php).
