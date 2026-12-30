# M14 Product Bundles checkout

The [Product Bundles 8.9.2 listing](https://woocommerce.com/products/product-bundles/)
and [configuration guide](https://woocommerce.com/document/bundles/bundles-configuration/)
are the public comparison sources recorded on 2026-12-29. The licensed
release artifact and independent inventory approval remain outstanding.

## Implemented and locally verified

The private `@tancommerce/product-bundles` integration installs pricing and
validation together through `tancommerce({ cartBundles: productBundlesCheckout() })`.
The CMS retains private configuration. The host opts into catalog visibility
and supplies purchase controls. Core rejects direct parent purchases.

| Scenario                                                               | Evidence                                                                                      |
| ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Add a configured bundle, change its price, and confirm                 | The prior quote is rejected and the new total is server-derived.                              |
| Add a fixed-price parent and individually priced children              | Each line retains its own amount for tax and order accounting.                                |
| Add a hidden fixed component                                           | Shopper cart, quote and order detail omit it while the private order and inventory retain it. |
| Repeat a visible variant in multiple components                        | Prices aggregate and the reservation holds the combined quantity.                             |
| Resize a bundle beyond available stock                                 | The operation fails without replacing the cart.                                               |
| Submit forged selections or mix hidden and visible uses of one variant | The request fails without modifying the cart.                                                 |

These scenarios run in `packages/core/tests/product-bundle-checkout.test.ts`
against the CMS HTTP handler and PGlite storage. The starter host scenario runs
in `packages/starter/tests/product-bundles.test.tsx`. These provide local evidence
for the implemented subset, including a zero-total order and stock decrement.
The refund allocation test uses the reserved checkout snapshot. A simulated
Stripe checkout and signed webhook exercise paid settlement and duplicate
delivery. The staff refund operation verifies the payment against the Stripe
fixture, records a partial refund, and restores only the selected component's
stock. Repeated requests do not submit another refund or restock again.
Unauthorized, conflicting and excessive requests are rejected. A failed
provider refund leaves the selected component stock unchanged.
The [foundation evidence](./m14-product-bundles-foundation.md) records the
configuration comparison.

## Staff order details

The workspace starter combines bundle and add-on descriptions for authorized
staff. Bundle descriptions use the stored product identity and component
selection, including the combined quantity for repeated visible variants.
They remain available when new bundle sales are disabled. Hidden fixed
components are identified as included in the staff view. Raw extension
configuration is excluded from the order response.

The [description tests](../../packages/product-bundles/tests/order-description.test.ts)
and [checkout integration test](../../packages/core/tests/product-bundle-checkout.test.ts)
cover historical data, malformed snapshots and denied staff access. Generated
registry starters omit the private extension registrations.

## Catalog-assisted editing

The workspace CMS editor searches published simple and variable products
and loads public catalog variants for the selected product. Changing the
product clears its old variant restrictions. Empty restrictions permit any
eligible variant. Hidden products or variants unavailable through the public
catalog can still be entered by ID. The server validates configuration
structure on save and checks catalog references when quoting the bundle. Search returns up to 50 published results per
query, so refine the search to find other products.

The [editor tests](../../packages/starter/tests/product-bundle-components-input.test.tsx)
cover selection, restrictions, product changes and failed searches.

## Remaining gates

Standalone and other bundle lines sharing a variant currently conflict. Mixed
visibility for the same variant, subscription
components and tiered discounts remain unsupported.
The workspace starter has purchase and whole-bundle editing controls. Generated
registry starters omit this private integration. Paid settlement and refund
execution above use a local Stripe fixture. Verify the integrated host against
Stripe sandbox before publishing this package. Confirm the licensed reference inventory
before any full extension parity claim.

## Wildcard variation selections

Visible components now accept published attribute term IDs for wildcard
variations. The server validates the terms against the product and variant,
normalizes their order, and carries them through cart revisions, repricing,
checkout and order snapshots. The workspace starter resolves the selected
attributes against the catalog before adding the bundle.

The [core integration tests](../../packages/core/tests/product-bundle-checkout.test.ts)
exercise missing, forged and conflicting selections, successful checkout,
quantity changes and unpublished terms. The
[starter tests](../../packages/starter/tests/product-bundles.test.tsx) cover
rendering, form parsing and a host checkout request. These are local checks
with PGlite. A single variant cannot carry different selections in the same
bundle because cart lines are currently keyed by variant. Hidden wildcard
components can use fixed merchant-selected terms as described below. The other
remaining gates above still apply.

## Fixed hidden wildcard components

A merchant can configure `fixedAttributeTermIds` for a hidden component with
one allowed variant. The server validates these terms against the published
product and variant at quote and checkout. Hidden components remain included
in stock and fulfillment and are omitted from public configuration and cart
views. A variant used elsewhere in the bundle must have the same selection
and visibility.

The [rule tests](../../packages/product-bundles/tests/rules.test.ts),
[checkout tests](../../packages/core/tests/product-bundle-checkout.test.ts)
and [editor tests](../../packages/starter/tests/product-bundle-components-input.test.tsx)
cover configuration restrictions, private projection, unpublished terms and
editing. The editor accepts term IDs entered by staff. A catalog-assisted
term picker for hidden components remains unavailable.

## Physical shipping representation

The [WooCommerce bundle configuration guide](https://woocommerce.com/document/bundles/bundles-configuration/#shipping)
describes assembled, unassembled and partially assembled bundles. It was
reviewed on 2026-12-29. Configure the private bundle's `shipping` field with
`{"mode":"unassembled"}` to ship components, or
`{"mode":"assembled","weight":"preserve"}` to ship a physical container.
Use `weight: "container"` for a fixed container weight. In assembled mode,
mark a component `shippedIndividually` to keep its own shipping properties.
Set the container's weight, dimensions and shipping class on the bundle
product or variant. A virtual container cannot contain assembled physical items.
Unconfigured bundles retain their existing shipping behavior.

The checkout projection uses the container's class and dimensions, adds the
weight of assembled physical components when requested, and aggregates their
merchandise value for shipping calculations. Individually shipped components
retain their own shipping properties. Product pricing, tax lines and inventory
remain separate. Repeated uses of one variant must agree on shipping mode.

The [checkout integration test](../../packages/core/tests/product-bundle-checkout.test.ts)
checks actual weight-rate quotes for assembled, partially assembled and
unassembled bundles, fixed versus preserved weight, a changed quote version
and rejection of a virtual container. The host receives the projected shipping
fields through the trusted adjustment callback. This does not verify external
carrier packages or a fulfillment service's representation of an assembly.

## Storefront layouts

The [WooCommerce layout guide](https://woocommerce.com/document/bundles/bundles-configuration/#layout)
documents Standard, Tabular and Grid. The private bundle configuration now
accepts these three layouts. Existing bundles default to Standard. The starter
renders a vertical list, a table with product, options and quantity columns, or
a responsive grid. All layouts submit the same server-validated selections.

The [definition tests](../../packages/product-bundles/tests/definition.test.ts)
reject unknown layouts. The [starter tests](../../packages/starter/tests/product-bundles.test.tsx)
check the CMS setting, rendering and checkout form fields. Theme-specific
presentation and deployed host verification remain open.

## Editing bundles in the cart

The [WooCommerce bundle configuration guide](https://woocommerce.com/document/bundles/bundles-configuration/#cart-editing)
describes an optional Edit link that opens the existing configuration.
Enable Allow editing in cart on the private bundle configuration to expose
the link in the workspace starter cart drawer. The product page loads the
current shopper's saved selections and submits an atomic replacement.
The server derives the bundle product from the existing cart line and checks
the current merchant setting, live catalog, price, stock and cart constraints.
A rejected edit leaves the original cart intact. Disabling the setting blocks
subsequent edits, including from a previously opened page.

The [checkout integration tests](../../packages/core/tests/product-bundle-checkout.test.ts)
cover disabled editing, a forged selection, a successful variant replacement,
stale checkout confirmation and disabling editing after a cart was created.
The [starter tests](../../packages/starter/tests/product-bundles.test.tsx)
cover saved selections, rendered edit fields and replacement through the
storefront handler. A deployed host still needs verification. Bundles added
before editing is enabled may need to be re-added to display the link.

## WooCommerce REST bundle conversion

The [Product Bundles REST reference](https://woocommerce.com/document/bundles-rest-api-reference/)
documents product and bundled-item properties. It was reviewed on 2026-12-30.
The workspace CMS component editor can preview a WooCommerce bundle product
and replace the component list after review. Set the other bundle document
fields to match the preview before saving.

`importWooProductBundle` accepts the REST product and a destination mapping.
Supply the currency, parent base amount in minor units, source-to-destination
product and variation IDs, and a reviewed shipping representation. For a
hidden simple product, supply its destination variant through `simpleVariants`,
keyed by WooCommerce product ID. Confirm that these products are simple and
the mapped variants belong to them. The
converter does not infer destination prices or shipping from the source.
It maps supported quantity limits, individual pricing, discounts, layout,
cart editing and variation restrictions. Live CMS loading and checkout
revalidate catalog ownership, publication, pricing and stock.

The converter rejects virtual bundles, alternate form locations and grouping,
title and description overrides, hidden thumbnails, context-specific visibility,
default attribute overrides, and optional items with minimum quantities above
one. Hidden items must satisfy the existing fixed-component constraints.
Subscription components and other unsupported catalog types require separate
migration. Review price rounding and shipping behavior with the merchant.
The REST product does not prove destination catalog equivalence.

[Converter tests](../../packages/product-bundles/tests/woo-import.test.ts) and
[CMS editor tests](../../packages/starter/tests/product-bundle-components-input.test.tsx)
cover conversion, rejection and explicit replacement. Licensed reference
execution and a deployed migration rehearsal remain open.
