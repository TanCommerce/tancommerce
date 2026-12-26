# External product sale pricing

[WooCommerce 11.4.1 external products](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/includes/class-wc-product-external.php) extend the product price behavior. The [Open Graph implementation](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/src/Internal/StructuredData/ProductOpenGraphTags.php) includes external products in single-price and sale-date metadata. The comparison was checked on 2026-12-26.

The native product editor supports an optional external sale price and
store-local start and end dates. The regular external display price remains
the base amount. A sale must be a non-negative whole minor-unit amount
below that base. The catalog returns the active price, regular price and
available UTC sale boundaries only while the sale is active. Existing
external products without sale settings retain their listed price.

The local CMS tests cover active and expired sales, invalid amounts, reversed
dates and a regular-price change that would invalidate a sale. The shared
sale-pricing tests cover store time zones and daylight-saving boundaries.
External products remain outbound links and cannot be added to the cart.
Starter sale presentation and metadata, independent host verification and
released artifacts remain open.

The starter presents both amounts on the same tax basis and emits sale metadata
only when the displayed price is available. Local tests cover the outbound
action, tax conversion and social metadata. Independent host verification and
released artifacts remain open.
