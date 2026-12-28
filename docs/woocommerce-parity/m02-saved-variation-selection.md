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

Guest lists, sharing, bulk transfers, multiple different choices for one
wildcard variant, independent host verification and published-artifact
verification remain outside this slice.
