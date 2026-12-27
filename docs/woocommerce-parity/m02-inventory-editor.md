# Product inventory editor

[WooCommerce 11.4.1 product data editor](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/includes/admin/meta-boxes/class-wc-meta-box-product-data.php)
and the [product settings guide](https://woocommerce.com/document/managing-products/product-editor-settings/)
provide the comparison for CAT-021. Sources checked 2026-12-27.

TanCommerce uses CMS product and variant editing. Staff manage the product's
sold-individually policy and variant SKU, quantity, tracking, backorders and
untracked stock status. The cart resolves these settings from stored records.
The existing cart test covers the limit across variants and stale quotes.

Run `vp test --maxWorkers=2 packages/core/tests/product-inventory-editor.test.ts packages/core/tests/cart.test.ts`.
The editor test exercises CMS staff saves, public write denial, invalid values,
stock exhaustion, backorders and untracked status. It also checks that generic
public reads omit private variant inventory.

This is local evidence for the supported variant-backed inventory model.
Browser verification of the CMS editor, other host storage adapters and
released-consumer checks remain open. WooCommerce's parent-managed shared stock
for variations requires separate verification and is outside this slice.
