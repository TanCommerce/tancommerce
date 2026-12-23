# Catalog page size

WooCommerce 11.4.1 adds a store default for Product Collection queries, with values from 1 to 100. The [pinned control](https://github.com/woocommerce/woocommerce/blob/1a45846da638c3de37a684554d5331a704df73e1/plugins/woocommerce/client/blocks/assets/js/blocks/product-collection/edit/inspector-controls/default-query-products-per-page-control.tsx) uses 12 when the store has no preference. This implements the CAT-028 setting for the starter catalog and the public `browseCatalog` default. Explicit query sizes remain available to hosts.

The CMS stores the private setting and checks staff permissions. The starter uses its native admin shell to edit it. Saves require atomic storage, a collection lock and the current revision. Invalid values, scoped credentials and stale writes are rejected. Public catalog responses contain the page size and pagination, without exposing the settings document.

The integration tests cover defaults, save, stale revisions, permissions and invalid input. The starter screen test covers a save through the CMS operation. Other host collection layouts and released artifacts still need verification before a broader parity claim.
