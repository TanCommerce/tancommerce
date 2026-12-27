# Store weight unit

The [WooCommerce 11.4.1 product settings](https://woocommerce.com/document/configuring-woocommerce-settings/products/)
include weight units. The [tagged weight utility](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/includes/wc-formatting-functions.php)
provides the reference for unit conversion. Sources checked 2026-12-27.

CMS staff can choose kilograms, grams, pounds or ounces in store setup.
The private setting is used by shipping quotes and product CSV handling.
Changing the setting reinterprets stored measurements without converting them.
Review existing product weights before saving.

The local test covers the default, staff permissions, invalid units and stale
versions. Shipping-weight and checkout-weight-shipping tests cover consumption
of the setting. The built-package CMS HTTP host check runs with
`pnpm --dir packages/starter weight-unit:verify-host` and uses simulated staff
authentication. Browser, published-consumer and external carrier verification
remain open.
