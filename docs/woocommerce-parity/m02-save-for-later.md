# M02 Save for Later

## Reference and scope

The [WooCommerce shopper lists advisory](https://developer.woocommerce.com/2026/06/26/shopper-lists/)
describes the experimental, account-based Save for Later experience. Compare
against the approved WooCommerce 11.4.1 baseline, reviewed 2026-12-28. This is
partial evidence for CAT-025, alongside [shopper product lists](./m02-shopper-product-lists.md).

## Ownership and behavior

TanCommerce owns private saved cart lines and the move operations. Enable
`saveForLater: true` with the checkout-enabled definition, a cart owner resolver
and a shopper-kind resolver that identifies signed-in accounts. The starter
enables the option with `TANCOMMERCE_SAVE_FOR_LATER=true`. The host owns
authentication and the account identity lifecycle. TanStack CMS supplies
private collections, operations and transactional storage.

Saving moves an entire cart line, including its quantity and variation
selection. Restoring checks current catalog price, availability, currency and
cart validation before moving the line. Saved lines do not reserve stock.
Removing a saved line leaves the cart unchanged. A conflict leaves both
collections unchanged and requires a fresh read before retrying.

The operations require writable CMS Postgres storage with atomic transactions
and document locks, as checkout does. Account identity is resolved on the
server. Guest, agent and API-key access is denied.

## Acceptance evidence

| Scenario                                  | Expected outcome                                                       |
| ----------------------------------------- | ---------------------------------------------------------------------- |
| Save a signed-in shopper's cart line      | The line leaves the cart and appears in private saved items.           |
| Restore a saved line after a price change | The cart uses the current catalog price.                               |
| Restore after stock becomes unavailable   | The saved line remains and the cart is unchanged.                      |
| Save the same line concurrently           | One request succeeds and the other reports a conflict or missing line. |
| Restore a wildcard variation              | The original attribute selection is retained.                          |
| Read another account's saved items        | Only the requesting account's items are returned.                      |
| Export account commerce data              | The account's saved items are included.                                |
| Use a guest, agent or API key             | The operation is denied.                                               |

Local evidence lives in `packages/core/tests/saved-cart-items.test.ts` and
`packages/starter/tests/saved-cart-items.test.tsx`. The starter drawer exposes
save, restore and removal only when the account operation is available.

## Claim limits

This slice is implemented and locally tested. Independent host verification and
published-artifact verification remain separate release gates. Guest lists,
sharing, independently configured WooCommerce block placements and the full
CAT-025 capability remain outside this slice.
