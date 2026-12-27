# Product dimension CSV

WooCommerce 11.4.1 maps the dimension columns using the store dimension unit in
its [CSV importer controller](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/includes/admin/importers/class-wc-product-csv-importer-controller.php).
The [CSV guide](https://woocommerce.com/document/product-csv-importer-exporter/)
describes the built-in import and export workflow. Sources checked 2026-12-27.

The staff CSV operations export effective simple-product dimensions using the
configured unit. Imports accept m, cm, mm, in and yd, convert to the store unit,
and round converted values to six decimal places. Values too small to represent
after conversion, invalid values and duplicate axes are rejected. An empty
supplied column clears that axis on update; omitted axes are preserved.
Updates clear the corresponding simple-variant override so the imported
product measurement takes effect.

Run `vp test --maxWorkers=2 packages/core/tests/product-csv-dimensions.test.ts`
for conversion, invalid input, staff authorization, update and export checks.
Variable-product CSV, spreadsheet locale parsing, released-consumer verification
and external host carrier verification remain outside this slice.
