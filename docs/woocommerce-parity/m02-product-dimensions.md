# Product dimensions

[WooCommerce 11.4.1 variation getters](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/includes/class-wc-product-variation.php)
inherit each empty variation measurement from the product.
[Products settings](https://woocommerce.com/document/configuring-woocommerce-settings/products/)
documents the store measurement unit. Sources checked 2026-12-27.

CMS staff can enter length, width and height on products and variations.
The staff dimension unit screen saves the private `dimension_unit` setting, which supports m, cm, mm, in and yd,
defaulting to cm. Empty or zero variation values inherit the corresponding
product value. Shipping adjustment hosts receive server-resolved measurements
and the unit for shipped items. Measurements and units affect quote versions.
Shopper requests cannot set them.

Local acceptance covers inheritance, invalid stored values, unit changes,
private fields, staff authorization, stale saves and client spoofing. Run
`vp test --maxWorkers=2 packages/core/tests/checkout-dimensions.test.ts`.
Host carrier integration, automatic conversion,
and released-consumer verification remain open. Changing the store unit
reinterprets existing values, so merchants must update measurements deliberately.

[Product dimension CSV](./m02-product-dimension-csv.md) covers subsequent simple-product import and export.
