# M02 saved product variation selection

The [WooCommerce shopper lists advisory](https://developer.woocommerce.com/2026/06/26/shopper-lists/)
is the reference for CAT-025 against WooCommerce 11.4.1, reviewed 2026-12-28.
TanCommerce's account product lists remain private and store product IDs.
A shopper can load a saved variable product's public attribute choices and
submit one choice per attribute. The server resolves the matching published
variation and uses the cart's current price, stock, currency and validation
rules. A wildcard selection is retained on the cart line. Conflicting choices
for the same wildcard variant are rejected. Adding an item leaves the list
unchanged.

The CMS-backed `packages/core/tests/shopper-product-lists.test.ts` covers
ownership, missing and foreign choices, forged input, current prices, stock
limits, conflicting wildcard selections and list preservation. The starter's
`packages/starter/tests/saved-product-options.test.tsx` covers on-demand
loading, form submission and unavailable choices.

The starter also offers a batch selection form for up to 100 saved products.
Shoppers can select simple products and one set of choices per variable product.
The server rechecks ownership, membership and each variation before committing
one cart revision. A failed selection or stock check leaves the cart unchanged.
The existing simple-only batch operation remains available.

The mixed batch is covered by the CMS integration test in
`packages/core/tests/shopper-product-lists.test.ts` and the starter form tests
in `packages/starter/tests/saved-product-batch.test.tsx`. [Browser guest lists](./m02-guest-product-lists.md) are supported. Sharing and
multiple different choices for one wildcard variant, independent host
verification and published-artifact verification remain open. A network failure
after a successful write requires checking the cart before retrying.
