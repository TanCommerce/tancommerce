# M02 stock availability filter selections

## Reference and boundary

Comparison target: WooCommerce core 11.4.1, checked 2026-12-24. The official
[11.4 developer advisory](https://developer.woocommerce.com/2026/12/01/woocommerce-11-4-pre-release/#product-collections-and-filters)
describes multi-selection for stock filters. The current
[Product Filters guide](https://woocommerce.com/document/woocommerce-store-editing/customizing-shop-page-catalog/filter-products/)
lists in-stock, out-of-stock and on-backorder as availability options.

TanCommerce owns published catalog matching and stock-state contracts. The
starter owns the query controls and URL state. TanStack CMS supplies
publication-aware product and variant reads. This slice extends the current
single-store catalog query and does not define collection layout or share
request-global filter state.

## Acceptance

| Scenario                                                                 | Observable result                                                                                                       |
| ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| Select one or more of in-stock, out-of-stock and on-backorder            | A product is returned when one of its public variants matches any selected state; filters are ORed within availability. |
| Select no availability state                                             | Availability imposes no restriction.                                                                                    |
| Combine availability with price, rating, category, tag or search filters | Different filters remain ANDed and are applied before pagination; totals reflect the final result set.                  |
| A product is hidden, draft or otherwise not public                       | It never appears, regardless of selected availability.                                                                  |
| A product has an external purchase destination                           | It matches in-stock; no inventory status is inferred from its display price.                                            |
| A grouped product has children in different availability states          | It matches a selected state when an eligible public child variant matches.                                              |
| A caller sends an unsupported status                                     | Core rejects with `RangeError`; the starter rejects malformed URL state.                                                |
| An older core receives a new multi-status query                          | The starter shows the unavailable-filter state instead of silently dropping the requested filter.                       |

The legacy `purchasable` and `unavailable` scalar values remain supported.
`purchasable` includes in-stock and on-backorder variants. A selected
`out-of-stock` state is variant-aware: a product with both available and
unavailable variants can match each selected state. This is the TanCommerce
contract and is not a claim that every WooCommerce product type aggregates
mixed variation states identically.

## Evidence and gaps

| Evidence stage   | State                                                                                                                                                                                                                                                                                                                                                   |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Specified        | This record and CAT-027 in the [11.4.1 delta](./core-11-4-1-delta.md).                                                                                                                                                                                                                                                                                  |
| Implemented      | `browseCatalog` filter contract version 2 accepts validated availability status selections.                                                                                                                                                                                                                                                             |
| Locally verified | CMS-backed core tests cover all three statuses, mixed selections, visibility, price composition and pagination; starter tests cover repeated URL parameters, checkbox state and older-core failure. The built starter rendered repeated in-stock/out-of-stock selections as checked controls and preserved both values in the canonical Open Graph URL. |
| Host verified    | Starter route evidence is local; independent host integration is unverified.                                                                                                                                                                                                                                                                            |
| Released         | Not established until the package release and published consumer are verified.                                                                                                                                                                                                                                                                          |

The starter also submits search and filters through the router when JavaScript
is available. The URL retains repeated taxonomy IDs for sharing and reloads.
The GET form remains available without JavaScript. Local tests cover form
submission and URL round trips. This applies on submit and does not automatically
refresh results on every selection.
The two collection forms also use router navigation on submit, preserving the
other collection's filters and page. Numeric search and price text and repeated
facet IDs survive URL serialization and reload.
The isolated PGlite catalog collection host check also passed for combined
attribute and availability selections and facet counts. It does not exercise
browser navigation or an independently deployed host.

CAT-027 remains partial. Further work on filters for
multiple collection instances, facet counts, asynchronous filter updates, and
indexed queries remain open. Merchant-defined stock states are unsupported.
