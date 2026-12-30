# Shopper product lists

CAT-025 inherited the [11.3.2 source](https://github.com/woocommerce/woocommerce/tree/11.3.2/plugins/woocommerce/src/Internal/ShopperLists). The [11.4.1 shopper list item](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/src/Internal/ShopperLists/ShopperListItem.php) retains product and variation identifiers and attributes; the [WooCommerce advisory](https://developer.woocommerce.com/2026/06/26/shopper-lists/) describes independent, disabled-by-default features. TanCommerce provides private, account-scoped named product lists through CMS operations. Lists store product identifiers and optional variation selections. They carry no prices, inventory reservations or checkout authority.

Configure the existing cart owner and shopper-kind resolvers. Only signed-in account shoppers can read, create, replace and delete their lists. The host must resolve a stable owner identity. Lists are scoped to the plugin instance and stored in a private CMS collection using atomic storage and collection locks. A list can contain up to 100 distinct products and an account can have up to 20 lists. Unpublished, deleted and catalog-hidden products cannot be added and are omitted from storefront reads. Account data exports retain the shopper's own saved identifiers, including products no longer published.

Enable `shopperLists: true` to register list operations. The starter uses
`TANCOMMERCE_SHOPPER_LISTS=true`. This is independent of `saveForLater`.
Both features are off by default, following the [WooCommerce experimental
shopper lists guidance](https://developer.woocommerce.com/2026/06/26/shopper-lists/).
Hosts upgrading from versions that registered lists automatically must opt in
to retain the storefront operations. Disabling lists leaves existing data in
place and preserves account privacy exports and erasure.

The starter hides navigation and product links when disabled and returns a
not-found response for the list page. The server also omits list mutation and
read operations, so hiding links is not the access control boundary.
`packages/core/tests/shopper-lists-configuration.test.ts` verifies registration
with neither feature enabled and with each enabled independently. The transport
and list tests cover the enabled account path. A deployed host must still verify
its configuration and identity integration.

Local acceptance exercises ownership isolation, guest rejection, input validation, product visibility, updates, renaming, deletion and export. Renaming changes only the list name under the collection lock, retaining saved identifiers even if products have since become unavailable. A shopper can add one saved simple product with exactly one active variant to their cart. The cart resolves current prices and stock and uses the existing revision checks and validation extensions. The saved list remains unchanged. Products requiring selection must be opened on the product page. The host still needs to verify its account identity integration and deployed storage. The starter provides list creation, renaming, deletion and product add/remove controls. The [mixed batch and variation selection](./m02-saved-variation-selection.md) supports selecting a variation per product. [Moving wishlist items](./m02-wishlist-move-to-cart.md) removes only the chosen entries after a successful cart update. [Browser guest lists](./m02-guest-product-lists.md) can be explicitly moved to an account. Sharing and multiple choices for a single wildcard variant remain open. A parity claim requires the remaining reference and release gates.
