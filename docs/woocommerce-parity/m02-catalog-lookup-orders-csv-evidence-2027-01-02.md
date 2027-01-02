# M02 catalog lookup, shipping, CSV and inventory evidence

## Reference and evidence boundary

This assessment compares selected M02 capabilities with WooCommerce **11.4.2**,
using official documentation and source paths from tag `11.4.2`. TanCommerce tests
ran on 2027-01-02 against `origin/main` at
`f3d5512b6b8c4d23f9eda0a21577b6237b1bf4bc`.

This is bounded local evidence for four inventory rows. It does not claim M02
completion, WooCommerce parity, hosted production behavior, or released-package
behavior.

## Executed verification

The first command passed seven files and 66 tests:

```sh
vp test run \
  packages/core/tests/catalog-discovery.test.ts \
  packages/core/tests/ucp-catalog-lookup.test.ts \
  packages/core/tests/virtual-product-shipping.test.ts \
  packages/core/tests/product-csv-import.test.ts \
  packages/core/tests/product-csv-ops.test.ts \
  packages/core/tests/variable-catalog-import.test.ts \
  packages/core/tests/product-inventory-editor.test.ts
```

A selected cart test also passed:

```sh
vp test run packages/core/tests/cart.test.ts \
  -t 'enforces sold-individually limits across product variants and rechecks stale carts'
```

These tests use local fixtures. No hosted TanStack CMS instance, WooCommerce
installation, provider, or published package was involved.

## Per-row observations

| Row     | Local result                                                                                                                                                                                                                                                                                                                                | Remaining gaps                                                                                                                                                                      |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CAT-006 | Local tests issue private downloads only for qualifying paid orders, enforce shopper ownership, reject unpaid or expired grants and public metadata reads, and retain unaffected download access after an attributed partial refund. Staff revocation/restoration and quantity-based limits are covered. The five-file run passed 18 tests. | Full merchant download configuration UI, all WooCommerce grant/expiry and file-storage options, host storage durability, and released-consumer behavior remain open.                |
| CAT-018 | Public discovery finds an active variant by SKU without exposing inactive SKUs and excludes unpublished matches. Lookup tests correlate product and variant IDs, deduplicate inputs, support a simple product whose variant shares its ID, and reject invalid or ambiguous requests.                                                        | Deleted-product behavior, every REST and Store API lookup path, host routing, and released-consumer behavior remain unverified.                                                     |
| CAT-019 | A virtual-only cart omits shipping and charges no retained shipping selection. Mixed-cart flat-rate pricing uses shippable lines only. Both local virtual-product shipping scenarios passed.                                                                                                                                                | Hosted shipping-method presentation, all provider-calculated shipping combinations, and released-consumer behavior remain unverified.                                               |
| CAT-020 | Simple and variable CSV fixtures cover supported parsing, type and field validation, exact minor-unit prices, SKU matching, duplicate handling, formula rejection, safe image-path handling, authorization, variable mappings, retry safety, and export of representable simple products and links. The seven-file run passed 66 tests.     | The complete WooCommerce CSV field inventory, all extensions' columns, large-file operational behavior, hosted admin interaction, and released-consumer behavior remain unverified. |
| CAT-021 | Staff can manage variant stock while public and invalid inventory edits are rejected. The selected cart test enforces the sold-individually limit across variants and rechecks stale carts.                                                                                                                                                 | Full product-editor parity, every stock-status and inventory combination, host-level authorization integration, and released-consumer behavior remain unverified.                   |

## Sources

- [WooCommerce 11.4.2 product data store](https://github.com/woocommerce/woocommerce/blob/11.4.2/plugins/woocommerce/includes/data-stores/class-wc-product-data-store-cpt.php)
- [WooCommerce product visibility documentation](https://woocommerce.com/document/managing-products/product-editor-settings/)
- [WooCommerce virtual and downloadable products](https://woocommerce.com/document/virtual-downloadable/)
- [WooCommerce 11.4.2 downloadable product source](https://github.com/woocommerce/woocommerce/blob/11.4.2/plugins/woocommerce/includes/class-wc-product-download.php)
- [WooCommerce 11.4.2 download handler source](https://github.com/woocommerce/woocommerce/blob/11.4.2/plugins/woocommerce/includes/class-wc-download-handler.php)
- [WooCommerce 11.4.2 simple product source](https://github.com/woocommerce/woocommerce/blob/11.4.2/plugins/woocommerce/includes/class-wc-product-simple.php)
- [WooCommerce product CSV importer and exporter](https://woocommerce.com/document/product-csv-importer-exporter/)
- [WooCommerce 11.4.2 product CSV importer](https://github.com/woocommerce/woocommerce/blob/11.4.2/plugins/woocommerce/includes/import/class-wc-product-csv-importer.php)
- [WooCommerce 11.4.2 product CSV exporter](https://github.com/woocommerce/woocommerce/blob/11.4.2/plugins/woocommerce/includes/export/class-wc-product-csv-exporter.php)
- [WooCommerce 11.4.2 product editor source](https://github.com/woocommerce/woocommerce/blob/11.4.2/plugins/woocommerce/includes/admin/meta-boxes/class-wc-meta-box-product-data.php)
