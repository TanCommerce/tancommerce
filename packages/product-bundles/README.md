# TanCommerce Product Bundles

This package provides bundle configuration and server-side resolution contracts.
It is currently a foundation. Bundle checkout, stock reservation, shipping,
refunds and storefront integration are not yet supported. Core rejects direct
purchase of bundle parents.

Register `productBundlesDefinition` and `productBundlesCms()` to manage private
bundle configurations and read the visible configuration through
`tancommerceGetProductBundle`. The `tancommerceQuoteProductBundle` operation
previews the server-priced selection without reserving stock. Hidden fixed components are resolved on the
server and cannot be submitted by shoppers. Bundle parents remain excluded
from the public catalog until checkout integration is available. The package
is private while this work is incomplete.

`quoteProductBundle` loads live catalog prices and checks available stock for a
server-side quote. This does not reserve inventory. The host must supply
catalog-verified variants to `resolveProductBundle` and
recheck stock atomically before any future checkout integration. Never use
shopper-supplied prices. The configuration collection is private CMS content.

The [WooCommerce Product Bundles guide](https://woocommerce.com/document/bundles/)
is the comparison source. Licensed reference verification remains open.
