# Variable product CSV export

The staff-only `tancommerceExportVariableProductsCsv` CMS operation accepts
`productIds` with one to 100 distinct native product IDs. It returns a CSV,
the number of exported parents, unsupported products and limitations. A
product is included only when its entire variation family can be represented.
The existing simple-product export remains separate.

The export creates new WooCommerce products using parent SKUs and local
attributes. It leaves WooCommerce IDs blank and lets WooCommerce generate product slugs.
Fixed and wildcard choices,
descriptive attributes, defaults, MPNs, prices, sale dates and supported
stock settings are included. Parent and variation SKUs must be unique across
the catalog. Published, active variations are required.

Products with taxonomy links, media, dimensions, downloads, cost overrides,
additional currencies or other unsupported settings are reported without
partial rows. Global WooCommerce attribute taxonomies and existing-product
updates require separate migration work. The currency column is informational
for WooCommerce, which uses the destination store currency. Verify the
destination settings, product selection, attribute behavior and imported
prices in a staging store before any cutover.

The [WooCommerce CSV guide](https://woocommerce.com/document/product-csv-importer-exporter/),
[11.4.1 exporter](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/includes/export/class-wc-product-csv-exporter.php)
and [11.4.1 importer](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/includes/import/abstract-wc-product-importer.php)
provide the reference format. The [CMS tests](../../packages/core/tests/variable-product-csv.test.ts)
cover authorization, fixed and wildcard choices, defaults, shared stock,
scheduled sales, unsupported products and duplicate SKUs. Local tests do
not establish a successful import into a hosted WooCommerce store.

Description line breaks and literal backslash-n sequences follow the
WooCommerce CSV exporter and importer escaping rules. The same conversion
is used by the simple and variable migration planners.

## Executable WooCommerce check

Run `python3 scripts/woocommerce-parity/verify-variable-csv-woo.py` with Docker,
Node.js and curl available. The script downloads the checksum-pinned
WooCommerce 11.4.1 archive, starts isolated WordPress and MariaDB containers
without published ports, imports the generated CSV and checks the resulting
parent, fixed and wildcard variations, default, description, price, shared
stock inheritance and the UTC boundaries of a whole-day variation sale in
America/New_York across the 2026 spring daylight-saving transition.
It removes its containers, volumes and network on exit. Docker may pull
the pinned images if they are absent locally.

The check passed locally on 2026-12-29. It uses explicit CSV column mappings
and a bounded fixture. A merchant must still verify destination settings
and the actual catalog before cutover.

Parent low-stock overrides require managed parent stock in the Woo CSV
export. Variation overrides require managed variation stock. Unsupported
combinations are reported without exporting the product. Explicit zero
thresholds are preserved and verified against the disposable Woo runtime.
