# M02 / 11.4.2 attribute-filter request evidence

## Reference behavior

In WooCommerce 11.4.2, the analytics attribute filter reads an attribute value from query state before using it in a REST path. It permits only alphanumeric, underscore, and hyphen characters. The tagged tests cover traversal, method-override query syntax, newline, Unicode lookalike digits, multiple IDs, arrays, and spaced names, and verify those values do not trigger a request.

- [WooCommerce 11.4.2 attribute filter](https://github.com/woocommerce/woocommerce/blob/11.4.2/packages/js/components/src/advanced-filters/attribute-filter.tsx)
- [WooCommerce 11.4.2 attribute-filter tests](https://github.com/woocommerce/woocommerce/blob/11.4.2/packages/js/components/src/advanced-filters/test/attribute-filter.test.tsx)

## TanCommerce behavior and local evidence

TanCommerce does not construct WooCommerce analytics REST paths. The starter serializes each collection's attribute IDs using `URLSearchParams`; the core validates selections against published attribute terms and returns no results for unknown or unpublished IDs. Attribute counts are computed by the commerce catalog operation.

`packages/starter/tests/catalog-collection-state.test.ts` now round-trips an attribute value containing query delimiters, a fragment marker, and a second-parameter-looking string. It verifies the value remains a single `recent.attributeTermIds` value, cannot overwrite `all.q`, and survives parse/serialize without mutation. The test file passed four tests. Existing `catalog-collection-filters.test.tsx` verifies independent collection state and preserving unknown selected IDs. Existing `catalog-attributes.test.ts` verifies published-value filtering, unknown/unpublished selection behavior, 100-value bounds, and result pagination.

TanCommerce's product-sales report supports server-side SKU substring search in variant-grouped rows, with an optional exact parent product ID. `packages/core/tests/order-administration.test.ts` verifies a SKU search returns only the matching sold variant across currencies and excludes the other sold variation. The separate [variation-search evidence](./m02-woo-11-4-2-variation-search-evidence.md) now records a staff-only operation for global and product-scoped searches across published variation SKUs, parent titles, and attribute values. The starter bundle editor uses the scoped search. It does not expose WooCommerce REST routes. It uses the same 30-suggestion request cap, with different matching/ranking and label serialization.

This evidence covers safe TanCommerce collection URL construction, the catalog's own filtering contract, report SKU search for sold variants, and the separate admin variation-search contract. It does not establish WooCommerce REST API compatibility or the WooCommerce analytics report UI.

## Evidence status and limitations

| Stage                  | State                                                                                                                                                                                                  |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Specified              | The WooCommerce request-path validation change and the TanCommerce collection-query boundary are documented here.                                                                                      |
| Implemented            | Starter collection state uses `URLSearchParams`; core catalog operations validate selected published term IDs; staff can search active published variations by product title, SKU, or attribute value. |
| Locally verified       | Focused starter and core tests cover query-value isolation, unknown terms, bounds, catalog filtering, sold-variant SKU search, and scoped/global variation search.                                     |
| Provider/host verified | Not applicable to URL-state serialization and local catalog query contracts.                                                                                                                           |
| Merged                 | The evidence and hostile-value test remain on the parity work branch pending a coherent PR batch.                                                                                                      |
| Released               | No released artifact evidence is claimed.                                                                                                                                                              |

Bulk taxonomy-edit request sizing remains a separate D1142-03 case. Variation search has local operation and bundle-editor evidence. WooCommerce REST wire compatibility, exact option-label formatting, and ranking equivalence remain open.
