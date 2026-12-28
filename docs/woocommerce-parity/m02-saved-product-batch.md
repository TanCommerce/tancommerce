# M02 saved product batches

The [WooCommerce shopper lists advisory](https://developer.woocommerce.com/2026/06/26/shopper-lists/)
is the reference for CAT-025 against WooCommerce 11.4.1, reviewed 2026-12-28.

Signed-in shoppers can add one of each selected saved simple product in a
single revision-checked cart update. The server verifies list ownership and
membership, resolves current catalog prices and stock, and applies the existing
cart validation extensions. A failure before the cart write leaves the cart
unchanged. Products requiring options must be selected individually. The list
itself remains unchanged.

The CMS-backed `packages/core/tests/shopper-product-lists.test.ts` covers
cross-account and guest denial, duplicate and foreign IDs, unsupported
variable products, successful batch updates, and stock failure without partial
cart changes. The starter exposes the batch action for the visible list.

[Mixed batches with one selected variation per product](./m02-saved-variation-selection.md)
are also supported through a separate operation. [Browser guest lists](./m02-guest-product-lists.md)
can be moved to an account. Sharing, multiple choices for one wildcard variant, independent host verification and
published-artifact verification remain open. A network failure
after a successful write can leave the client uncertain, so the starter asks
the shopper to check the cart before retrying.
