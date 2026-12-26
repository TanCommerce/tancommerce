# External product price previews

The [WooCommerce 11.4.1 Open Graph source](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/src/Internal/StructuredData/ProductOpenGraphTags.php) includes price tags for simple and external products with a price. The comparison was checked on 2026-12-26.

The starter converts an external product's optional listed price using the same
published product tax profile and display policy used for other catalog prices.
It emits price and currency metadata only when the displayed price is available.
Missing prices and unavailable tax presentation omit the tags. The external link
remains an outbound action and does not create a cart item.

Local tests cover taxable and non-taxable prices, missing profiles, unavailable
display and missing prices. A seeded, built starter returned the external price
tags in the HTML head. External sale dates, regular prices, stock metadata,
independent hosts and released artifacts remain outside this increment.
