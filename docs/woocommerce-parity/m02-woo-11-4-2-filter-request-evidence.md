# M02 / 11.4.2 attribute-filter request evidence

## Reference behavior

In WooCommerce 11.4.2, the analytics attribute filter reads an attribute value from query state before using it in a REST path. It permits only alphanumeric, underscore, and hyphen characters. The tagged tests cover traversal, method-override query syntax, newline, Unicode lookalike digits, multiple IDs, arrays, and spaced names, and verify those values do not trigger a request.

- [WooCommerce 11.4.2 attribute filter](https://github.com/woocommerce/woocommerce/blob/11.4.2/packages/js/components/src/advanced-filters/attribute-filter.tsx)
- [WooCommerce 11.4.2 attribute-filter tests](https://github.com/woocommerce/woocommerce/blob/11.4.2/packages/js/components/src/advanced-filters/test/attribute-filter.test.tsx)

## TanCommerce behavior and local evidence

TanCommerce does not construct WooCommerce analytics REST paths. The starter serializes each collection's attribute IDs using `URLSearchParams`; the core validates selections against published attribute terms and returns no results for unknown or unpublished IDs. Attribute counts are computed by the commerce catalog operation.

`packages/starter/tests/catalog-collection-state.test.ts` now round-trips an attribute value containing query delimiters, a fragment marker, and a second-parameter-looking string. It verifies the value remains a single `recent.attributeTermIds` value, cannot overwrite `all.q`, and survives parse/serialize without mutation. The test file passed four tests. Existing `catalog-collection-filters.test.tsx` verifies independent collection state and preserving unknown selected IDs. Existing `catalog-attributes.test.ts` verifies published-value filtering, unknown/unpublished selection behavior, 100-value bounds, and result pagination.

WooCommerce's variation autocompleter also has a scoped product query and an all-variation search endpoint. TanCommerce's product-sales report supports server-side SKU substring search in variant-grouped rows, with an optional exact parent product ID. `packages/core/tests/order-administration.test.ts` verifies a SKU search returns only the matching sold variant across currencies and excludes the other sold variation. This supports finding sold variants in the report, but it is not a general variation picker and does not return unsold variations as autocomplete options.

The starter's Product Bundles editor now filters the selected product's already-loaded variations by SKU or ID. `packages/starter/tests/product-bundle-components-input.test.tsx` verifies matching and nonmatching options, retention of a selected variation while hidden by the filter, and visibility again when the query is cleared. This serves bundle configuration only. It does not provide WooCommerce's general all-variation endpoint, server-side search, or formatted variation-title matching.

This evidence covers safe TanCommerce collection URL construction, the catalog's own filtering contract, and report SKU search for sold variants. It does not establish WooCommerce REST API compatibility or the WooCommerce analytics report UI. General variation autocomplete remains an unresolved parity gap.

## Evidence status and limitations

| Stage                  | State                                                                                                                                                 |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Specified              | The WooCommerce request-path validation change and the TanCommerce collection-query boundary are documented here.                                     |
| Implemented            | Starter collection state uses `URLSearchParams`; core catalog operations validate selected published term IDs.                                        |
| Locally verified       | Focused starter and core tests cover query-value isolation, unknown terms, bounds, catalog filtering, and sold-variant SKU search in product reports. |
| Provider/host verified | Not applicable to URL-state serialization and local catalog query contracts.                                                                          |
| Merged                 | The evidence and hostile-value test remain on the parity work branch pending a coherent PR batch.                                                     |
| Released               | No released artifact evidence is claimed.                                                                                                             |

Bulk taxonomy-edit request sizing and general WooCommerce variation-search autocomplete remain separate D1142-03 cases. The bundle editor's local SKU/ID filter is bounded evidence and does not close the global variation-search case.
