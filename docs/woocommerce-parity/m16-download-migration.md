# Downloadable product migration preview

The [WooCommerce downloadable product guide](https://woocommerce.com/document/digital-downloadable-product-handling/)
and [product REST controller](https://woocommerce.github.io/code-reference/files/woocommerce-includes-rest-api-controllers-version3-class-wc-rest-products-controller.html)
were reviewed on 2026-12-30 for the 11.4.1 comparison. Virtual shipping and
download access are independent settings.

Run `node scripts/woocommerce-parity/migration-downloads.mjs /protected/manifest.json`.
The manifest has `woocommerceVersion` set to `11.4.1` and a `rows` array.
Each row contains `kind` (`product` or `variation`), `targetId`, `data` (the
authorized WooCommerce REST record) and `assets` (a map from each source
download ID to a host-owned private asset ID). The product case supports simple
products. For variations, independently verify the target variant's parent.

The tool returns proposed CMS fields for manual review. It preserves the
virtual flag, download names, limits and expiry. Blank and -1 limits map to
unlimited. A zero download limit blocks the preview because the target uses
zero for unlimited access. Zero expiry maps to no expiry. The
[11.4.1 permission code](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/includes/wc-order-functions.php#L440-L460)
multiplies the limit by purchased quantity and starts expiry from completion
or the current date. TanCommerce currently uses a per-file limit and starts
expiry after payment. The report flags these differences for review.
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
