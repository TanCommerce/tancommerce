# M02 external and grouped product CSV import

The staff CSV operation accepts WooCommerce 11.4.1 external and grouped rows
with a stable SKU. Product SKUs are stored on the CMS product for these types.
Simple products retain their variant SKUs. The importer rejects collisions
between parent and variation SKUs and updates only a matching product type.

External products accept HTTP(S) destinations without credentials and an optional
button label, display price and sale dates. No destination is fetched. An
unpriced external product has no checkout variation. Grouped products resolve
ordered child SKUs to simple products after creating the batch, including
forward references. Missing, duplicate, recursive and non-simple children block
the entire transaction. An omitted relationship column preserves existing links
and an empty column clears them.

The Woo snapshot converter requires stable SKUs on the source products and
group children. It resolves child IDs from the supplied source inventory.
The exporter supports SKU-filtered external and grouped products when their
SKUs are unique. Source products without SKUs and media requiring a host
adapter remain unsupported. External display prices do not authorize a local
checkout. Host and released-package verification remain open.

Local tests cover staff authorization, unsafe URLs, price and stock validation,
ordered links, atomic rejection, updates and export. See the
[WooCommerce CSV guide](https://woocommerce.com/document/product-csv-importer-exporter/),
[11.4.1 importer](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/includes/import/class-wc-product-csv-importer.php)
and [exporter](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/includes/export/class-wc-product-csv-exporter.php).
