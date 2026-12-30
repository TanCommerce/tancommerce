# M16 product links migration

The [WooCommerce REST product reference](https://woocommerce.github.io/woocommerce-rest-api-docs/v3.html#product-properties)
and [11.4.1 product REST controller](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/includes/rest-api/Controllers/Version3/class-wc-rest-products-controller.php)
describe `upsell_ids` and `cross_sell_ids`. The controller was checked on
2026-12-30.

When either field appears in a snapshot, include its array for every product.
Use an empty array for a verified absence of links. The converter resolves
source IDs within the same snapshot to unique simple-product SKUs. Missing,
duplicate, self-referencing, non-simple and unrepresentable links block the
entire conversion. Each field supports up to 100 links.

The staff importer resolves the SKUs after writing the products in its atomic
transaction. The local CMS test imports linked products and a scheduled sale,
exports them and reconciles both link fields. A missing or ambiguous target
SKU must be resolved before import. Source IDs are never used as target IDs.

This scope excludes links to products outside the snapshot and links to
non-simple products. Verify the target store's product recommendations after
migration before claiming production equivalence.
