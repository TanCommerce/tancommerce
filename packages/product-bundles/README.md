# TanCommerce Product Bundles

This extension supplies merchant bundle configuration, server-priced previews
and opt-in cart checkout. Host applications must register the bundle integration
explicitly.

## Host integration

Register `productBundlesDefinition` with the CMS definition and
`productBundlesCms()` with the CMS runtime. Install the matching checkout
integration on the TanCommerce plugin.

```ts
import {
  productBundlesDefinition,
  productBundlesCms,
  productBundlesCheckout,
} from "@tancommerce/product-bundles";
import { tancommerce } from "tancommerce";

// Include productBundlesDefinition in defineCmsDefinition({ plugins: [...] }).
const plugins = [
  tancommerce({ cart: true, cartBundles: productBundlesCheckout() }),
  productBundlesCms(),
];
```

Configure a published bundle product with exactly one active parent variant and
a private product bundle document. The host can read bundle catalog entries with
`readCatalog({ includeBundles: true })` or
`readCatalogProduct(id, { includeBundles: true })`. Only enable this option
when the host routes bundle purchases through the bundle operations.

Use `tancommerceGetProductBundle` for the visible configuration and
`tancommerceQuoteProductBundle` for a server-priced preview. Submit
`{ productId, quantity, selection: [{ key, variantId, quantity }] }` to
`tancommerceAddCartBundle`. Use `tancommerceSetCartBundleQuantity` or
`tancommerceRemoveCartBundle` with a cart variant ID to change the whole
bundle. Checkout rechecks configuration, prices and stock. The host provides
shopper authentication, storefront controls and payment configuration.

## Current limits

Hidden fixed components are reserved and retained in private order records.
Repeated variants with the same visibility are combined for stock and pricing.
A variant cannot be both visible and hidden within one bundle. A variant
already in the cart cannot be added again through another bundle or as a
standalone item. Remove the conflicting item first. Wildcard variations,
subscription components, tiered discounts, alternate layouts and shipping modes
need further work. The workspace starter offers purchase and whole-bundle
editing controls when `TANCOMMERCE_PRODUCT_BUNDLES=true`. Generated registry
starters omit this integration. Paid settlement and restocking require
additional verification.

See the [WooCommerce Product Bundles guide](https://woocommerce.com/document/bundles/).
Licensed release inventory and independent acceptance remain open. No full
extension parity or release claim is made.

## Reviewed WooCommerce migration

Use `importWooProductBundle` to convert a REST product with explicit catalog
mappings. Hosts can opt into preview and private configuration creation with
`productBundlesCms({ authorizeImport })`. The host must authorize each source
and destination pair. See the [migration guide](../../docs/woocommerce-parity/m16-bundle-import.md)
for draft requirements, retries and verification limits.
