# Product CSV linked-product export

WooCommerce 11.4.1 exports upsells and cross-sells using the linked product SKU,
falling back to a store-local ID when a SKU is unavailable. The TanCommerce
export uses unique simple-product SKUs only and never invents a portable ID.

| Scenario                                                                              | Expected result                                                                                    |
| ------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| A simple product has ordered upsells or cross-sells                                   | The corresponding column contains the linked SKUs in saved order.                                  |
| A linked product is missing, has multiple variants, or has an ambiguous or unsafe SKU | The entire affected column is empty and the result reports an omission for that product and field. |
| A non-staff user requests an export                                                   | The operation rejects the request.                                                                 |

The core operation owns the export and checks staff access. The local CMS
integration test is in `packages/core/tests/product-csv-ops.test.ts`.

The import still rejects nonempty linked-product columns. Variable, grouped and
other non-simple linked products, SKUs containing list delimiters, and
store-local ID fallbacks remain unsupported. No released-artifact or host
verification is established for this slice.

[WooCommerce 11.4.1 exporter](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/includes/export/class-wc-product-csv-exporter.php)
and [CSV guide](https://woocommerce.com/document/product-csv-importer-exporter/).
