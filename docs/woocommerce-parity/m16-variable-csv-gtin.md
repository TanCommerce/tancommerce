# Variation GTIN mapping

WooCommerce 11.4.1 variation global identifiers map to the numeric GTIN
field on the TanCommerce variant. This extends the existing mapped variable
catalog import and CSV migration path.

| Scenario                                                | Expected result                                                               |
| ------------------------------------------------------- | ----------------------------------------------------------------------------- |
| A variation contains a numeric GTIN with leading zeros  | CSV export, migration planning and the native import preserve the exact text. |
| A source variation has an unsupported identifier format | The mapping is rejected.                                                      |
| Two variations use the same GTIN                        | Planning and native import reject the conflict.                               |
| The target contains an unexpected or changed GTIN       | Reconciliation fails.                                                         |
| A variable parent has a GTIN                            | The CSV migration rejects the row because the parent model has no GTIN field. |

The supported formats are 8, 12, 13 and 14 numeric digits. WooCommerce
supports additional global identifier formats. SKU and source inventory
requirements remain in force. This is a bounded migration path and does not
provide general in-place WooCommerce CSV updates.

Local CMS tests cover import, idempotence and conflicts. The migration planner
and reconciliation tests cover the same identifiers. The
[disposable WooCommerce verification](../../scripts/woocommerce-parity/verify-variable-csv-woo.py)
imported the generated CSV into checksum-pinned WooCommerce 11.4.1 and read
back the exact variation GTIN. This does not establish host or released-artifact
verification.

[WooCommerce 11.4.1 variation REST controller](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/includes/rest-api/Controllers/Version3/class-wc-rest-product-variations-controller.php)
and [CSV importer](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/includes/import/class-wc-product-csv-importer.php).
