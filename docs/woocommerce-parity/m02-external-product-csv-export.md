# External product CSV export

The staff product export includes bounded WooCommerce 11.4.1 external-product
rows. External destinations remain outbound links and are never fetched.
The existing simple-product importer cannot import these rows.

| Scenario                                                        | Expected result                                                                       |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| A published external product has a destination and button label | The row has type `external`, the HTTP(S) destination and the label.                   |
| The product has an enabled display price and scheduled sale     | Regular and sale amounts use the stored currency, and local sale dates are preserved. |
| No display price is enabled                                     | Price and currency cells are empty.                                                   |
| The destination contains credentials or an unsafe scheme        | The product is reported as unsupported and no row is emitted.                         |
| A product has a private image reference                         | The reference is omitted and the result reports the omission.                         |
| The product has no supported SKU                                | The SKU cell is empty and the result reports the limitation.                          |

The TanCommerce product model has no external-product SKU. SKU-filtered exports
therefore do not select external products. Importing a new row into WooCommerce
without a SKU cannot establish a stable update match. The bounded export does
not implement external-product import or host media URL resolution. Related
product links require unique simple-product SKUs.

Local CMS integration tests cover destination validation, optional prices,
sale dates, omissions and staff access through the existing export operation.
A host installation and released package remain unverified.

References

- [WooCommerce 11.4.1 CSV exporter](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/includes/export/class-wc-product-csv-exporter.php)
- [WooCommerce 11.4.1 external product class](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/includes/class-wc-product-external.php)
- [Product CSV importer and exporter guide](https://woocommerce.com/document/product-csv-importer-exporter/)
- [Base product CSV export](./m02-product-csv-export.md)
