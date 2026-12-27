# Local catalog readiness checks

WooCommerce 11.4.1 [checks identifiers](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/src/Internal/AgentReadiness/Checks/MissingGtinCheck.php)
and [positive prices](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/src/Internal/AgentReadiness/Checks/MissingRegularPriceCheck.php)
for published products and variations. Its [field rules](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/src/Internal/AgentReadiness/ProductFields.php)
exclude virtual and downloadable items from identifier requirements.

The staff-only `tancommerceGetCatalogReadiness` operation checks supported
published simple and variable products for published variants, variant GTINs
and positive prices. Hidden products are omitted. Virtual and downloadable
items do not require GTINs. Each collection is limited to 1,000 published
records and an oversized scan fails explicitly.

This is a local diagnostic. It sends no data to agents or shopping channels.
Channel-specific rules, brand and MPN exemptions, image checks, duplicate
GTINs, consent and connection management, and provider validation remain open.
It does not declare a product ready for an external channel.

Run `vp test --maxWorkers=2 packages/core/tests/catalog-readiness.test.ts`.

Run `pnpm --dir packages/starter run catalog-readiness:verify-host` after building to verify the CMS operation with PGlite and staff authorization. This checks local catalog readiness only.
