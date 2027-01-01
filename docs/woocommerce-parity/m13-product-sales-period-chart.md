# M13 product sales period chart evidence

## Reference and boundary

The WooCommerce core comparison target is 11.4.1, tag commit
`1a45846da638c3de37a684554d5331a704df73e1`. WooCommerce released 11.4.1 as stable on 2026-12-17. The official
[Analytics guide](https://woocommerce.com/document/woocommerce-analytics/) and
[Products Report guide](https://woocommerce.com/document/woocommerce-analytics/products-report/) were
checked on 2027-01-01. The Analytics guide documents an Items Sold chart, current and comparison
period series, interval selection based on the date range, and line or bar display. The Products
Report guide documents all-products, single-product, product-comparison, and search views.

The pinned [Products report screen](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/client/admin/client/analytics/report/products/index.js)
passes its current report query to both summary and chart requests. In comparison mode it requests
per-product chart segments. The pinned
[Products stats data store](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/src/Admin/API/Reports/Products/Stats/DataStore.php)
applies included-product filters to both totals and interval queries. TanCommerce therefore applies
the current product, category, and search filters to chart series. Existing period summary cards
remain whole-store totals, as documented in the preceding
[period comparison evidence](./m13-product-sales-period-comparison.md).

The `tancommerce` product-sales operation supplies daily and store-local hourly totals from
authorized saved orders. When product report filters are active, it aggregates only matching
product lines and counts each matching order once per date and currency. The starter reuses its
existing sales-chart builder and controls. TanStack CMS continues to provide staff sessions,
collection authorization, operation dispatch, routes, and the admin shell. The report-specific
operation and chart belong to TanCommerce; this increment does not require an upstream CMS change.

## Acceptance scenarios

| Scenario                                                                        | Expected result                                                                                                                                                          |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Authorized staff opens a product report for a date range                        | Items sold, orders, and net sales are charted over the range. Counts combine currencies; net sales remain separated by currency.                                         |
| Staff filters by one product, selected categories, or a product name/SKU search | The chart contains only matching sales. An order containing several matching products contributes once to the Orders series.                                             |
| Staff compares the current period with the previous period or previous year     | Current and comparison chart series use the same product, category, and search filters. The summary cards retain the whole-store comparison semantics already specified. |
| Staff selects a weekly interval                                                 | Buckets follow the store's configured first day of the week.                                                                                                             |
| Staff views a one-day range and selects hourly intervals                        | Store-local hour slots include quiet hours; repeated daylight-saving hours remain distinct by UTC offset.                                                                |
| The selected range supports day, week, month, quarter, or year intervals        | Available intervals follow the WooCommerce guide's range-length options, and chart points align by interval position for the compared range.                             |
| A period has no matching sales                                                  | Its chart series is zero-filled over the visible range. Net-sales currency options are not combined.                                                                     |
| The previous-period request fails or is malformed                               | Current-period chart data remains available and no comparison series is shown; the report identifies comparison unavailability.                                          |
| Current report data is unavailable or malformed                                 | The product report remains unavailable; no stale chart or comparison series is shown.                                                                                    |
| Staff lacks authorized product/report access                                    | The existing TanStack CMS operation authorization rejects the request; no client-supplied totals or prices are trusted.                                                  |

## Evidence state

| Stage                  | State                                                              | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                |
| ---------------------- | ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Specified              | Complete for this increment                                        | Frozen WooCommerce baseline and commit, official guides and check date, pinned implementation references, ownership, acceptance scenarios, and exclusions are recorded above.                                                                                                                                                                                                                                           |
| Implemented            | Complete in this worktree                                          | The operation exposes filtered daily and hourly product chart totals; the starter wires a reusable product sales chart and passes the same report filters to period comparison requests.                                                                                                                                                                                                                                |
| Locally verified       | Passed on 2026-12-22                                               | `vp run ready` passed: core 144 files/1,048 tests passed with 2 files/24 tests skipped and no type errors; create 5/14; starter 81/323 with 1 file/1 test skipped; Paystack 11/60; Flutterwave 11/56; min/max has no test files. Builds, formatting (909 files), lint/type checks (592 files), Sherif, Knip, Kiira, and Markdown link checks passed. Focused product/category report coverage passed 6 files/113 tests. |
| Hosted CI              | Passed on PR #287                                                  | All required PR checks passed on head `a0a2602129559dcf0518fee1eb0545d7cbbaa87f`, including both core shards, PostgreSQL quantity-rule concurrency, workspace verification, docs, changeset, analysis, CodeQL, zizmor, and ready. [PR #287](https://github.com/TanCommerce/tancommerce/pull/287) records the check results.                                                                                             |
| Provider/host verified | Not applicable to payment providers; external host not established | This report does not call a payment provider. TanStack CMS staff and operation behavior is exercised locally; no separate external host has been verified.                                                                                                                                                                                                                                                              |
| Merged                 | Merged 2026-12-23                                                  | PR #287 merged to `origin/main` as `24068dfe1457cb2d42c59e7b08ed3a38e8dfa560`. The post-merge CI run [51204408478](https://github.com/TanCommerce/tancommerce/actions/runs/51204408478) passed, including the aggregate ready gate.                                                                                                                                                                                     |
| Released               | Not established                                                    | No package publication or released starter artifact is claimed.                                                                                                                                                                                                                                                                                                                                                         |

## Known limitations and parity exclusions

- WooCommerce product-comparison mode exposes per-product chart segments. TanCommerce's separate
  per-product chart increment is documented in
  [M13 product comparison chart evidence](./m13-product-sales-comparison-chart.md) and merged by
  PR #288 with post-merge CI and security checks passed. Single-variable-product variation charts
  are a separate increment documented in
  [M13 product variation sales chart evidence](./m13-product-variation-sales-chart.md) and were
  merged by PR #289 after its required hosted checks passed. Post-merge main CI is recorded in the
  variation evidence document.
- Product chart periods use TanCommerce's existing order-placement dates and refund attribution to
  the original order placement. WooCommerce Analytics has configurable date basis and records
  refunds on their return date. Recorded product item refunds now use that event-date attribution
  through the shared report builder, as specified and merged in the [M13 refund-date increment](./m13-product-sales-refund-date.md).
- Charting is capped at 366 buckets and reports an explicit message for larger daily ranges. This
  UI bound is not a performance target or a production-readiness claim.
- The report scans authorized saved orders synchronously. No performance target or large-store
  production claim is made.
- This increment does not close M13, the M08 core-parity gate, or WooCommerce core parity.
