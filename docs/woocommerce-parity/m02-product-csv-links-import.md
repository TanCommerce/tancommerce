# Product CSV linked-product import

TanCommerce imports the WooCommerce 11.4.1 `Upsells` and `Cross-sells` columns
as ordered links to simple products by unique SKU. The staff preview validates
references without writing. Import repeats validation inside an atomic storage
transaction and resolves forward references after creating products.

| Scenario                                                                          | Expected result                                                         |
| --------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| A link points to a simple product later in the file                               | The imported product links to the new product in the supplied order.    |
| A link is missing, ambiguous, self-referential, or points to a non-simple product | Preview or import reports the field and row. Import writes no products. |
| An update omits a link column                                                     | Existing links in that column are preserved.                            |
| An update supplies an empty link column                                           | Existing links in that column are cleared.                              |

The core parser and CMS integration tests cover these cases. Staff permissions
and atomic storage are required. Store-local `id:` references, escaped list
delimiters and non-simple targets remain unsupported. Host and released-artifact
verification remain open.

[WooCommerce 11.4.1 importer](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/includes/import/class-wc-product-csv-importer.php)
and [CSV guide](https://woocommerce.com/document/product-csv-importer-exporter/).
