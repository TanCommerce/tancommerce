# M13 product sales comparison chart evidence

## Reference and boundary

The WooCommerce core comparison target is 11.4.1, tag commit
`1a45846da638c3de37a684554d5331a704df73e1`. WooCommerce released 11.4.1 as stable on 2026-12-17. The official
[Products Report guide](https://woocommerce.com/document/woocommerce-analytics/products-report/) and
[Analytics guide](https://woocommerce.com/document/woocommerce-analytics/) were checked on 2027-01-01.
The Products Report guide documents selecting multiple products for comparison. The pinned
[Products report screen](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/client/admin/client/analytics/report/products/index.js)
uses item-comparison mode for multiple selected products and requests product segments. The pinned
[Products stats data store](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/src/Admin/API/Reports/Products/Stats/DataStore.php)
applies product constraints in report data queries.

The new daily and hourly product totals are part of the `tancommerce` product sales operation. The
starter renders a separate chart for each selected product while reusing the existing interval,
metric, period, and currency controls. Server-derived order values and product IDs form the chart
data; product names come from the staff-authorized product picker. Orders and shopper identifiers
are not included in the chart response.

TanStack CMS continues to provide staff sessions, collection authorization, operation dispatch,
routes, and the admin shell. The report output and starter chart are TanCommerce behavior; this
increment requires no upstream TanStack CMS change. It builds on the [product sales period chart](./m13-product-sales-period-chart.md),
[period comparison](./m13-product-sales-period-comparison.md), and
[category filter](./m13-product-sales-category-filter.md) increments.
The single-variable-product chart is tracked separately in
[product variation sales chart evidence](./m13-product-variation-sales-chart.md).

## Acceptance scenarios

| Scenario                                                                      | Expected result                                                                                                                                                              |
| ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Staff selects two or more products                                            | Each selected product has its own chart with current and, when requested, comparison-period series. No selected products are combined into one product series.               |
| A selected product has no matching sales                                      | Its chart is zero-filled for the visible dates and periods, including the selected currency for net sales.                                                                   |
| A product has multiple variants in one order                                  | Item and net-sales values include all matching variants; that order counts once for the product in each date and currency bucket.                                            |
| A report uses multiple currencies                                             | Items and orders combine currency totals only for count metrics; net sales remain separated by currency.                                                                     |
| Product, category, or search filters are active                               | Per-product chart rows obey the same filters as the selected-product report. An unselected product or nonmatching line contributes no chart totals.                          |
| The selected range is one store-local day                                     | Hourly slots include quiet hours and retain repeated daylight-saving hours as separate slots with their UTC offsets.                                                         |
| Per-product chart data is missing or malformed for a multi-product comparison | The loader reports the product report unavailable instead of silently presenting a combined or incomplete comparison chart.                                                  |
| Staff lacks report permission                                                 | The existing TanStack CMS operation authorization rejects the request. The client cannot provide prices or totals, and chart results expose no order or shopper identifiers. |

## Evidence state

| Stage                  | State                                                              | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ---------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Specified              | Complete for this increment                                        | WooCommerce 11.4.1 and its tag commit, official documentation and check date, pinned implementation references, ownership boundary, scenarios, and exclusions are recorded above.                                                                                                                                                                                                                                                                                                           |
| Implemented            | Complete in the current worktree                                   | Core emits server-derived daily and hourly totals by selected product. The starter validates required comparison data and renders accessible per-product charts.                                                                                                                                                                                                                                                                                                                            |
| Locally verified       | Passed on 2026-12-23                                               | Focused comparison coverage passed 5 files/108 tests. `vp run ready` passed: core 144 files/1,049 tests with 2 files/24 tests skipped and no type errors; create 5/14; starter 81/326 with 1 file/1 test skipped; Paystack 11/60; Flutterwave 11/56; min/max has no test files. All package builds passed; formatting passed for 911 files; lint/type checks passed for 592 files; Sherif, Knip, Kiira, and Markdown links passed.                                                          |
| Provider/host verified | Not applicable to payment providers; external host not established | The report makes no payment-provider call. No external TanStack CMS host has been verified for this increment.                                                                                                                                                                                                                                                                                                                                                                              |
| Merged                 | Merged 2026-12-23                                                  | PR [#288](https://github.com/TanCommerce/tancommerce/pull/288) merged at `95d5dd2c72917272dea594d09a3ca48934400fcd` from head `cc3f1bdc382de460c640fc27a083ceea69bc1cb5`. Post-merge main CI [51213112596](https://github.com/TanCommerce/tancommerce/actions/runs/51213112596), CodeQL [51213112152](https://github.com/TanCommerce/tancommerce/actions/runs/51213112152), and Actions security [51213112609](https://github.com/TanCommerce/tancommerce/actions/runs/51213112609) passed. |
| Released               | Not established                                                    | No package publication or released starter artifact is claimed.                                                                                                                                                                                                                                                                                                                                                                                                                             |

## Known limitations and parity exclusions

- The chart uses TanCommerce's saved order-placement date and refund attribution to original order
  placement. WooCommerce Analytics reports refunds on the date the return occurred; these reporting
  semantics are not made equivalent by product segmentation.
- The per-product charts use the existing TanCommerce interval bucketing and controls. Exact chart
  output has not been compared against an executable WooCommerce 11.4.1 store.
- This increment does not close M13, the M08 WooCommerce core-parity gate, or WooCommerce core
  parity. No extension-parity claim follows from this work.
