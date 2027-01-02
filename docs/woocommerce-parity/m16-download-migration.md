# Downloadable product migration preview

The [WooCommerce downloadable product guide](https://woocommerce.com/document/digital-downloadable-product-handling/)
and [product REST controller](https://woocommerce.github.io/code-reference/files/woocommerce-includes-rest-api-controllers-version3-class-wc-rest-products-controller.html)
were reviewed on 2026-12-30 for the 11.4.1 comparison. The bounded product
download settings in this manifest are also accepted from 11.4.2 product
records. WooCommerce 11.4.2 does not change the product REST controller in the
tagged diff. Virtual shipping and download access are independent settings.

Run `node scripts/woocommerce-parity/migration-downloads.mjs /protected/manifest.json`.
The manifest has `woocommerceVersion` set to `11.4.1` or `11.4.2` and a `rows`
array.
Each row contains `kind` (`product` or `variation`), `targetId`, `data` (the
authorized WooCommerce REST record) and `assets` (a map from each source
download ID to a host-owned private asset ID). The product case supports simple
products. For variations, independently verify the target variant's parent.

The tool returns proposed CMS fields for manual review. It preserves the
virtual flag, download names, limits and expiry. Blank and -1 limits map to
unlimited. A zero download limit blocks the preview because the target uses
zero for unlimited access. Zero expiry maps to no expiry. The
[11.4.2 permission code](https://github.com/woocommerce/woocommerce/blob/11.4.2/plugins/woocommerce/includes/wc-order-functions.php#L440-L460)
multiplies the limit by purchased quantity and starts expiry from completion
or the current date. The preview enables TanCommerce's per-unit limit option.
TanCommerce starts expiry after payment, and the report flags that difference
when expiry is set.
Missing, duplicate or URL-shaped asset mappings also block the entire batch.
Source file URLs are never fetched or included in the report.

Before applying fields in the authorized CMS editor, verify each source-to-target
identity, private asset ownership and delivery policy. Import the files through
the host's private media process first. Verify a paid checkout, denied access
for another shopper, expiry and exhausted limits on the target host. Keep the
manifest and output private. This preview does not create assets, write CMS
records, migrate historical entitlements or authorize cutover.

The [local tests](../../scripts/woocommerce-parity/migration-downloads.test.mjs)
cover physical and virtual downloads, variation mapping, redaction and rejected
inputs. A representative deployed host and licensed source export remain open.

## Per-unit limits

The preview sets `downloadLimitPerUnit` on the product or variation. Checkout
multiplies a positive limit by the purchased quantity and freezes the result in
the order snapshot. Staff regeneration uses the original purchased quantity.
An effective limit above 100,000 blocks the operation. Zero remains unlimited
in TanCommerce, so a WooCommerce zero-download limit cannot be imported.
Existing products keep their per-file behavior unless the option is enabled.

The [quantity tests](../../packages/core/tests/download-quantity.test.ts) and
[staff regeneration test](../../packages/core/tests/admin-download-access.test.ts)
cover scaling, unchanged defaults, invalid values, bounds and regeneration.
