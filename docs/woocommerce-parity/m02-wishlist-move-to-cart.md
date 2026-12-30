# M02 moving saved products to the cart

The [WooCommerce shopper lists advisory](https://developer.woocommerce.com/2026/06/26/shopper-lists/)
describes moving wishlist items into the cart. In the
[11.4.1 wishlist frontend](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/client/blocks/assets/js/blocks/wishlist/frontend.ts#L186)
the action adds one item and removes its list entry only after the cart accepts it.

The starter now offers Move to cart for account lists. The
`tancommerceAddSavedSelectionsToCart` operation accepts `move: true` to
remove the selected entries when the cart update succeeds. Without that flag,
existing callers continue to copy products to the cart. Current catalog prices,
stock, currency and cart validation apply. Other saved variations of the same
product remain in the list.

The cart and list changes commit in one storage transaction with collection
locks and revision checks. A missing or changed list entry, a conflicting cart
revision, an unavailable product or a rejected cart leaves both unchanged.
A lost response still requires checking the cart and list before retrying.

The [CMS integration tests](../../packages/core/tests/shopper-product-lists.test.ts)
cover ownership, forged products, changed stock and price, replay and
preservation of other saved variations. The [starter batch tests](../../packages/starter/tests/saved-product-batch.test.tsx)
cover the selection controls. Independent host and released artifact verification
remain open. Multiple choices for the same wildcard variant in the cart remain
unsupported.
