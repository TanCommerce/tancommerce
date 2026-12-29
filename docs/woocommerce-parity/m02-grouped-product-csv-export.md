# Grouped product CSV export

The staff product export includes grouped-product rows using the WooCommerce
11.4.1 `Grouped products` column. Children retain their stored order and must
have unique, representable simple-product SKUs.

| Scenario                                                                    | Expected result                                                                  |
| --------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| A group contains two supported children                                     | The column lists their SKUs in the stored order.                                 |
| A child has no representable SKU, is repeated or refers to the group itself | The entire relationship field is omitted and the result identifies the omission. |
| A group has its own variants                                                | The product is reported as unsupported.                                          |
| The group has no supported SKU                                              | The SKU cell remains empty and the result reports the limitation.                |

The existing simple-product importer does not import grouped rows. Grouped
products have no supported SKU in the current TanCommerce model, so SKU-filtered
exports do not select them. WooCommerce can export store-local ID references for
children without SKUs. TanCommerce omits those references because they cannot
identify products across stores.

Local CMS integration tests cover ordering and omissions. Host installation and
released-package verification remain open.

[WooCommerce 11.4.1 grouped CSV exporter](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/includes/export/class-wc-product-csv-exporter.php)
and [base product CSV export](./m02-product-csv-export.md).
