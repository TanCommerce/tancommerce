# M02 saved wishlist variation choices

The [WooCommerce shopper lists advisory](https://developer.woocommerce.com/2026/06/26/shopper-lists/)
describes experimental logged-in wishlists and Save for Later. Its wishlist
accepts selected variations and moves them to the cart. The reference is
WooCommerce 11.4.1, reviewed 2026-12-28.

A signed-in shopper can save distinct variation selections for a product in a
list, remove them, and move a selected variation to the cart using current catalog
prices and stock. Existing lists without selections remain readable. The server
validates ownership, list membership and variation choices. Cart writes
resolve the selection again, so a changed or unavailable variation cannot use
an old price or bypass stock checks.

The CMS integration test in `packages/core/tests/shopper-product-lists.test.ts`
covers ownership, forged choices, persistence, cart resolution and clearing.
The starter options test covers restoring the saved choice.

The advisory describes logged-in lists. Browser guest lists are a TanCommerce
convenience. Public sharing is not established as a required core capability by
this reference. A cart cannot currently combine different choices that resolve to the same
wildcard variant. Custom host placement and independent host and release
verification remain open.
