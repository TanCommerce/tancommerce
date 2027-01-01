# M14 Product Bundles foundation

## Reference

The [WooCommerce Product Bundles listing](https://woocommerce.com/products/product-bundles/)
reported version 8.9.2 on 2026-12-29. The
[Product Bundles guide](https://woocommerce.com/document/bundles/) was checked
on the same date. It describes simple, variable and subscription
components, variation restrictions, repeated products, individual and combined
quantity limits, quantity discounts, visibility, layouts, pricing and shipping.
The [configuration guide](https://woocommerce.com/document/bundles/bundles-configuration/)
provides the merchant settings reference. A licensed release artifact and its
digest have not been independently verified. No extension parity claim is made.

## Boundary and evidence

The private `@tancommerce/product-bundles` workspace package owns configuration,
public configuration projection and server-side quote calculation. TanStack CMS
owns collection access, revision storage and operations. The starter provides a structured CMS component editor. Core rejects direct
purchase and catalog listing of unintegrated bundle parents. The package remains
private until checkout and release gates are satisfied.

| Scenario                                                                           | Local evidence                                                                                                                                            |
| ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Select repeated components                                                         | The resolver aggregates quantities by variant and applies per-component discounts in minor units.                                                         |
| Select an unknown variant or submit a price                                        | The server rejects the request.                                                                                                                           |
| Find allowed variants while editing a bundle                                       | The starter editor searches the selected product's active, published variants by title, SKU, or option value and preserves selections hidden by a filter. |
| Hide a fixed included component                                                    | The public operation omits it and the server inserts its fixed quantity.                                                                                  |
| Configure an unpublished product, cross-product variant or duplicate configuration | The CMS loader rejects the configuration.                                                                                                                 |
| Quote more than available stock                                                    | The server rejects the quote.                                                                                                                             |
| Attempt a direct parent purchase                                                   | Core rejects the purchase and excludes the parent from catalog results.                                                                                   |

Tests reside in `packages/product-bundles/tests/rules.test.ts`,
`packages/core/tests/product-bundles.test.ts` and
`packages/core/tests/cart.test.ts`. These are local checks of the foundation.
They do not establish checkout, provider or host verification.

## Subsequent checkout work

The [checkout evidence](./m14-product-bundles-checkout.md) records the later
implementation and local verification of bundle expansion, stock reservations,
order snapshots, tax and shipping allocations, and simulated Stripe settlement
and refunds. The workspace starter has opt-in purchase and editing controls.

Standalone and other bundle lines sharing a variant remain unsupported, as do
mixed visibility for one variant, wildcard attribute selections, subscription
components, quantity-based discount tiers and alternate
shipping modes. Verify a published host integration against Stripe sandbox
and independently review the licensed reference inventory before claiming
extension parity.
