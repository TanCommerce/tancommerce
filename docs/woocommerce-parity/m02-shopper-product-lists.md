# Shopper product lists

The [WooCommerce shopper lists source](https://github.com/woocommerce/woocommerce/tree/11.3.2/plugins/woocommerce/src/Internal/ShopperLists) is the inherited reference for CAT-025. TanCommerce provides private, account-scoped named product lists through CMS operations. A list stores product identifiers only. It carries no prices, inventory reservations or checkout authority.

Configure the existing cart owner and shopper-kind resolvers. Only signed-in account shoppers can read, create, replace and delete their lists. The host must resolve a stable owner identity. Lists are scoped to the plugin instance and stored in a private CMS collection using atomic storage and collection locks. A list can contain up to 100 distinct products and an account can have up to 20 lists. Unpublished, deleted and catalog-hidden products cannot be added and are omitted from storefront reads. Account data exports retain the shopper's own saved identifiers, including products no longer published.

Local acceptance exercises ownership isolation, guest rejection, input validation, product visibility, updates, deletion and export. The host still needs to verify its account identity integration and deployed storage. Sharing, guest lists, list-to-cart transfers and storefront UI are outside this slice. A parity claim requires the remaining reference and release gates.
