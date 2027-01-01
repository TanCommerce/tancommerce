# M02 / WooCommerce 11.4.2 variation search evidence

## Reference behavior

WooCommerce 11.4.2's variation autocompleter supports a product-scoped variation query and a general variation search query. Its tagged tests exercise SKU and formatted variation-title matching, query encoding, malformed product IDs, arrays, empty values, and control characters.

- [WooCommerce 11.4.2 variation autocompleter](https://github.com/woocommerce/woocommerce/blob/11.4.2/packages/js/components/src/search/autocompleters/variations.tsx)
- [WooCommerce 11.4.2 variation autocompleter tests](https://github.com/woocommerce/woocommerce/blob/11.4.2/packages/js/components/src/search/autocompleters/test/variations.test.ts)

## TanCommerce behavior

The `tancommerceSearchProductVariations` CMS operation requires an authenticated staff session and CMS read permission for the product, variant, attribute, and attribute-term collections. It returns only active, published variations under a published variable product. It supports global search and a product-scoped lookup, matching parent product titles, variation SKUs, and published attribute values. The starter bundle editor uses the scoped lookup, shows formatted product and variation attributes, and preserves selections while merchants filter results.

The operation returns at most 30 suggestions, matching the reference request size. A product-scoped request without a search phrase lists the first supported suggestions. The operation does not expose WooCommerce REST routes or response shapes. TanCommerce accepts one opaque product ID and rejects array-valued selectors. It formats labels with attribute names, while the reference suggestion keyword uses attribute option strings. Search ranking and the serialized API shape remain different.

## Independent acceptance evidence

| Scenario                                                                                               | Evidence                                                                                                                                                                                |
| ------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Search by variation SKU, parent title, or an attribute value                                           | `packages/core/tests/variation-search.test.ts` verifies each match and the formatted result.                                                                                            |
| Reject shoppers, malformed requests, unpublished parents, inactive variants, and out-of-scope products | The same core test verifies authorization, validation, publication, activity, and scoping cases.                                                                                        |
| Bound the response to the reference suggestion page size                                               | The core test seeds 31 matching variations and verifies 30 returned suggestions.                                                                                                        |
| Search and select variations in bundle configuration                                                   | `packages/starter/tests/product-bundle-components-input.test.tsx` verifies the scoped server request, SKU/ID filtering, and retention of selected variants hidden by the active filter. |

## Evidence status and limitations

| Stage                  | State                                                                                                                         |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Specified              | WooCommerce 11.4.2 source and tests are mapped in the versioned source inventory.                                             |
| Implemented            | Staff-only scoped and global variation search is registered in core, and the starter bundle editor uses the scoped operation. |
| Locally verified       | Focused core and starter tests cover search, access, publication, scoping, and selection behavior.                            |
| Provider/host verified | Not applicable to this local CMS operation. Representative-host rendering and permissions remain unverified.                  |
| Merged                 | This implementation remains on the parity work branch.                                                                        |
| Released               | No released artifact evidence is claimed.                                                                                     |

The implementation provides the merchant search behavior used by the TanCommerce bundle editor. It does not claim WooCommerce REST compatibility, identical query ranking, or identical suggestion labels.
