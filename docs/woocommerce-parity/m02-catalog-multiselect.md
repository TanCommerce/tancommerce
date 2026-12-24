# M02 multiple catalog taxonomy selections

## Reference

WooCommerce 11.4.1 is the comparison release, checked on 2026-12-23. The
[developer advisory](https://developer.woocommerce.com/2026/12/01/woocommerce-11-4-pre-release/#product-collections-and-filters)
describes multiple selections for category, attribute and stock filters and
independent filter state for each Product Collection. The official
[Product Filters guide](https://woocommerce.com/document/woocommerce-store-editing/customizing-shop-page-catalog/filter-products/)
and [tagged filter implementation](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/src/Blocks/BlockTypes/ProductFilters.php)
provide the reference for CAT-027.

## Scope and ownership

The core public catalog accepts multiple category and tag IDs. Selections are
combined with OR within a taxonomy and AND across taxonomies. Categories include
published descendants. Existing singular IDs are combined with the corresponding
array. An unknown or unpublished selected ID yields an empty result. Empty arrays
add no filter. Results are filtered before ordering and pagination.

TanCommerce owns the query contract and visibility enforcement. TanStack CMS
supplies published taxonomy reads and protected relation access. The host owns
placement and URL state for each collection. The starter provides keyboard-accessible
checkbox groups and preserves selections across search and pagination. It falls
back to single selection when the installed core lacks the multi-selection contract.

## Acceptance

| Scenario                                  | Result                                                         |
| ----------------------------------------- | -------------------------------------------------------------- |
| Select two categories, including a parent | Products from either category and published descendants match. |
| Select two tags with the categories       | Products must match one category and one tag.                  |
| Request consecutive pages                 | Totals and page boundaries reflect the filtered products.      |
| Run two queries with different selections | Each returns its own matching products.                        |
| Include a hidden or unknown taxonomy ID   | No products are returned.                                      |
| Include a draft product                   | The product is excluded.                                       |

The CMS-backed scenarios are in `packages/core/tests/catalog-browse.test.ts`.
Existing category and tag tests cover single selections and visibility. Starter
tests cover form values, page links, URL parsing and older-core behavior.

## Evidence and gaps

| Stage                     | State                                                       |
| ------------------------- | ----------------------------------------------------------- |
| Specified                 | This record and the [11.4.1 delta](./core-11-4-1-delta.md). |
| Implemented               | Core category and tag query arrays.                         |
| Locally verified          | CMS-backed tests, workspace build and `vp check`.           |
| Provider or host verified | No independent storefront verification.                     |
| Released                  | Requires verification of the published artifact.            |

CAT-027 remains partial. Category/tag and stock-status selections are handled in
separate evidence records; see [stock filter multi-selection](./m02-stock-filter-multiselect.md).
Attribute multi-selection, independent interactive controls for multiple
collections on one page, optional facet counts and indexed queries remain
outside this slice.
