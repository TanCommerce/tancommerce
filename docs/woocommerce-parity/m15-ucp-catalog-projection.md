# UCP catalog projection

The optional host projection follows the required product and variant fields in the [UCP 2026-04-08 reference](https://ucp.dev/2026-04-08/specification/reference/) and the [WooCommerce 11.4.1 UCP implementation](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/src/Internal/ProductFeed/Mapping/UcpProductMapper.php). The [WooCommerce API guide](https://developer.woocommerce.com/docs/apis/store-api/ucp) describes the surrounding discovery, catalog, cart and checkout routes.

`projectUcpCatalogProduct` accepts a product already authorized for the storefront. It produces the supported product and variant fields with integer minor-unit prices. The host must supply accurate variant titles for products with multiple variants. Mixed currencies, invalid prices, duplicate IDs, grouped and external products are unsupported.

This helper does not expose a UCP endpoint or advertise discovery. Search, lookup, detail, pagination, media, options, consent, session ownership, idempotency and checkout handoff remain unverified and open. Do not enable discovery until the host implements and verifies those capabilities.

The host-facing `searchUcpCatalog` helper filters an explicitly authorized snapshot by text, merchant category and minor-unit price. It uses stable ID ordering and request-bound cursors. Unsupported currencies and invalid projections fail explicitly. The host must enforce visibility, consent, rate limits and transport, and supply accurate variant titles and category values. This helper does not install a public route.

`lookupUcpCatalog` resolves product and variant IDs in a host-authorized snapshot. It deduplicates input IDs, correlates each returned variant with exact or featured inputs, and applies category and price filters. Unknown IDs produce no products. The host remains responsible for the UCP envelope and transport.

## Product detail

The [UCP 2026-04-08 lookup specification](https://ucp.dev/2026-04-08/specification/catalog/lookup/) defines single-product resolution, effective selections and option availability. `getUcpProductDetail` resolves product or variant IDs against host-authorized snapshots, using host-supplied concrete options and titles. It reports selection relaxation, variant precedence, and existence and stock signals for alternatives. Price filtering requires an explicit matching currency.

Wildcard and ambiguous option combinations are unsupported. The helper does not provide an HTTP envelope, discovery, consent, or checkout. The [local tests](../../packages/core/tests/ucp-product-detail.test.ts) do not establish host protocol conformance.
