# M02 linked products

## Reference and ownership

[WooCommerce linked products](https://woocommerce.com/document/related-products-up-sells-and-cross-sells/)
distinguishes merchant-selected upsells on product pages and cross-sells in
the cart from automatically generated related products. The comparison target
is WooCommerce 11.4.1, checked on 2026-12-23.

TanCommerce adds two product relations to the native CMS editor. The public
catalog resolves links through publication, catalog visibility and the store's
out-of-stock display policy. The starter renders product-page upsells and
cart cross-sells using the resulting public product links. The checkout remains
usable if optional recommendation lookup fails. Host storefronts can call
`readCatalogProductLinks` and `readCatalogRelatedProducts` and choose their own
presentation. Related products share a category or tag and exclude the source
and its upsells.

## Acceptance and limits

| Scenario                                                      | Observable result                                                                                                                              |
| ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Staff selects links                                           | The CMS editor saves distinct product references in the chosen order. Self-links, duplicates and more than 100 entries per field are rejected. |
| A linked product is unpublished, search-only or hidden        | It is absent from public recommendation results. A direct link to a hidden product remains governed by the existing product-page policy.       |
| The store hides out-of-stock products                         | Out-of-stock recommendations are omitted.                                                                                                      |
| A cross-sell is already in the cart or appears more than once | The starter omits it or shows it once, preserving the first remaining occurrence.                                                              |
| An anonymous CMS reader reads the source product              | Raw link fields are absent; the public catalog API returns only eligible target products.                                                      |
| Recommendation lookup fails                                   | The product and checkout pages remain usable without recommendations.                                                                          |
| Products share a category or tag                              | The public related-products API returns eligible matches, excludes the source and its upsells, and respects the requested limit.               |

The starter shows up to four cart cross-sells and four related products. Related
results use deterministic product ID ordering. WooCommerce's default shuffles
them. The current catalog implementation scans the visible catalog to match
relations. CSV relationship import/export and theme-specific layouts remain
open. No extension or full catalog parity claim follows from this increment.
