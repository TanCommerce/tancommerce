# M02 public catalog query filters

## Reference and scope

The reference is WooCommerce 11.4.1, compared on 2026-12-23. The
[11.4 release notes](https://developer.woocommerce.com/2026/12/17/woocommerce-11-4-release-notes/)
and [11.4 developer advisory](https://developer.woocommerce.com/2026/12/01/woocommerce-11-4-pre-release/#product-collections-and-filters)
describe Product Collection filtering, multiple selections and independently
scoped filters. The official [filter guide](https://woocommerce.com/document/woocommerce-store-editing/customizing-shop-page-catalog/filter-products/)
and [Product Collection guide](https://woocommerce.com/document/woocommerce-store-editing/customizing-shop-page-catalog/product-collection-block/)
describe the storefront controls. The
[tagged filter implementation](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/src/Blocks/BlockTypes/ProductFilters.php)
is the source reference for CAT-027.

TanCommerce supplies a bounded server-side query contract for price, availability
and minimum approved rating. Filter contract version 2 adds repeated availability
status selections while retaining version 1's scalar purchasable/unavailable
values. Each invocation has its own filter values.
Existing category, tag and search filters remain available. Results are filtered
before ordering and pagination. The starter provides independent price, availability and minimum-rating controls and preserves them in page links.

## Ownership

`tancommerce/catalog` owns public product selection, money bounds, stock policy
and approved-rating aggregation. TanStack CMS supplies publication-aware reads
and field authorization. The host owns storefront placement, URL state and
controls. No WordPress block or global request state is copied.

## Acceptance scenarios

| Scenario                                                                                                        | Observable result                                                           |
| --------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| A product has USD 100 and USD 900 variants and the requested range is USD 400–600 minor units                   | It is excluded because no single price meets both bounds.                   |
| A published product has a qualifying price in another currency                                                  | It is excluded without currency conversion.                                 |
| A variant has no available stock and backorders are disabled                                                    | The product matches `unavailable` when public visibility permits it.        |
| One or more in-stock, out-of-stock, or on-backorder states are selected                                         | A product matches when at least one public variant has one selected state.  |
| A product contains variants in multiple availability states                                                     | The product can match more than one selected state.                         |
| Two requests use different filter values                                                                        | Each returns its own results and total without affecting the other request. |
| A hidden or draft product matches the filter                                                                    | It is excluded from results and totals.                                     |
| A product has only pending reviews                                                                              | It does not match a minimum rating.                                         |
| A filter has an unsupported currency, reversed or noninteger bounds, invalid availability, or an invalid rating | The request rejects with `RangeError`.                                      |
| The filtered result spans multiple pages                                                                        | Totals and page boundaries reflect the filtered set.                        |

The CMS-backed scenarios are in `packages/core/tests/catalog-browse.test.ts`.
Starter behavior is tested in `packages/starter/tests/catalog-view.test.ts` and
`packages/starter/tests/catalog-pagination.test.ts`.
Price and availability are evaluated over public product variants, so different
variants can satisfy the two filters and a product with mixed variant states can
match multiple availability selections. External products match in-stock.
A merchant's hide-out-of-stock policy applies before public results are exposed.

## Evidence and gaps

| Stage                     | Evidence                                                                       |
| ------------------------- | ------------------------------------------------------------------------------ |
| Specified                 | This scope and the [11.4.1 delta](./core-11-4-1-delta.md).                     |
| Implemented               | `browseCatalog` accepts validated per-query filters.                           |
| Locally verified          | CMS-backed catalog tests, workspace build, `vp check` and hygiene.             |
| Provider or host verified | No independent host verification. Starter controls are locally tested.         |
| Released                  | Requires a merged, passing release and verification of the published artifact. |

CAT-027 remains partial. Stock status multi-selection is specified and locally
verified in [its evidence record](./m02-stock-filter-multiselect.md). Attribute
multi-selection, independent storefront controls for multiple collections,
dynamic facet counts and indexed queries remain unverified or unsupported. This
slice makes no WooCommerce core parity claim.
