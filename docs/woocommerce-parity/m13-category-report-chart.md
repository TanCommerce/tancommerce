# M13 category report chart evidence

## Reference and scope

The WooCommerce core comparison baseline is 11.3.2, tag commit
`aada54f1a9169e352e1bb32be99a5949dbafe6d7`, frozen on 2026-12-14. The official
[Categories Report guide](https://woocommerce.com/document/woocommerce-analytics/categories-report/)
and [Analytics guide](https://woocommerce.com/document/woocommerce-analytics/)
were checked on 2026-12-21. WooCommerce documents Items sold, Net sales, and
Orders indicators, selecting a metric for the chart, current and comparison
period visibility, line and bar chart types, and day, week, month, quarter, and
year interval choices based on range length. Its Analytics guide also allows an
hour interval for a one-day range.

The report remains in the TanStack CMS `AdminShell` and uses CMS theme tokens.
The pinned CMS InterfaceRenderer chart node renders static bar rows and does
not provide the selectable time-series controls required by this report, so the
interactive chart remains a starter view. This slice does not require an
upstream CMS change.

## Implemented behavior

- The category report returns whole-store daily totals by store-local date and
  currency. Each row contains only date, currency, items sold, net sales, and
  order count. It contains no order, customer, payment, or refund identifiers.
- The starter chart supports Items sold, Net sales, and Orders. Items sold and
  Orders combine currencies. Net sales uses a currency selector and never
  combines unlike currencies.
- Staff can select day, week, month, quarter, or year buckets when available
  for the selected range. The selector uses inclusive local calendar-day counts
  at 7, 28, 90, and 366 days to resolve the overlapping range descriptions in
  the WooCommerce guide. This boundary interpretation still requires an
  executable WooCommerce comparison before exact interval parity can be
  claimed.
- A one-local-day category report also returns whole-store hourly totals. Staff
  can select the hour interval for that range. Hour buckets use the store time
  zone and include the UTC offset, so repeated daylight-saving hours are
  separate and skipped hours are absent. The response contains only aggregated
  currency totals and exposes no order or customer identifiers.
- Weekly buckets start on Monday. The starter currently has no setting that
  maps to WordPress's documented Week Starts On preference.
- Calendar intervals sum daily totals from the authorized report result.
  Quiet buckets show zero, rows outside the selected dates are excluded, and
  the comparison period aligns by interval position.
- Counts combine currencies. Net sales remains separate by currency. The
  current and comparison periods can be shown or hidden independently, and the
  chart can switch between line and bar forms.
- Charting is limited to 366 buckets. A longer display gives staff an explicit
  message to narrow the range or choose a wider interval.
- Incomplete saved sales or refund data retains the report's incomplete-data
  warning. Totals beyond safe integer bounds and unavailable report data do not
  render partial values as complete.
- The chart includes an expandable HTML data table. Its surfaces, text,
  borders, focus, and chart colors use TanStack CMS theme variables in light
  and dark themes.

## Acceptance scenarios

| Scenario                                                                                                  | Expected outcome                                                                                                                                                                                        |
| --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Two paid orders on one store-local date contain USD and EUR lines.                                        | The report returns one total row per currency with saved tax-exclusive net sales and distinct order counts. Shopper and order identifiers are absent.                                                   |
| An order is placed near midnight UTC and the store timezone is behind UTC.                                | The daily row uses the same store-local placement date as the report.                                                                                                                                   |
| Staff selects a range of 7, 28, 90, or 366 inclusive local dates.                                         | The interval selector exposes, respectively, week, month, quarter, or year in addition to finer intervals documented for that range. The selected interval groups its daily rows into calendar buckets. |
| Staff selects a one-local-day range containing paid orders in multiple hours.                             | The selector offers Hour and Day. Hourly values use store-local order placement time, retain separate currency totals, and include zero values for quiet hours.                                         |
| A store-local day starts or ends with a daylight-saving transition.                                       | The report returns only real local-hour slots. A repeated hour has separate UTC-offset labels, while a skipped hour has no bucket.                                                                      |
| An hourly report contains a failed order or an order outside the selected store-local date.               | Failed orders do not contribute. An order outside the authorized date discovery range causes the report to fail closed.                                                                                 |
| A selected period crosses a month, quarter, year, or Monday week boundary.                                | Each daily total is assigned to its calendar bucket. Empty buckets display zero, and interval labels identify the bucket start or period.                                                               |
| A range contains daily rows outside its selected start or end date that share an overlapping week bucket. | Those out-of-range rows do not contribute to the chart.                                                                                                                                                 |
| Staff switches between Items sold, Net sales, and Orders.                                                 | The chart and data table change metric. Counts combine currencies, while net sales remains separate by currency.                                                                                        |
| Staff switches between Line and Bar and hides the comparison period.                                      | The chart type changes and the comparison series is removed while current-period data remains visible.                                                                                                  |
| A report has unresolved saved sales or refund allocations.                                                | The existing incomplete-data warning remains. The chart does not claim complete totals.                                                                                                                 |
| A date range produces more than 366 chart buckets or totals exceed safe integer bounds.                   | The starter gives an explicit range or unavailable message and does not silently truncate or render a partial chart as complete.                                                                        |
| A request lacks staff access or the host does not authorize an order.                                     | The existing report operation denies access or omits the inaccessible order. No public chart operation exposes private order records.                                                                   |

## Evidence state

| Stage                  | State                                                                                                                            | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Specified              | Complete for the daily, hourly, and calendar interval scope described here. Configurable week-start behavior remains unresolved. | The official WooCommerce guides were checked on 2026-12-21. Scenarios cover range selection, hourly/DST behavior, calendar aggregation, currency separation, comparisons, quiet buckets, limits, incomplete data, and staff authorization.                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Implemented            | Complete locally for hourly behavior and the existing daily-through-yearly controls.                                             | Core hourly totals use the authorized order-report discovery and contain aggregate currency values only. Starter controls consume store-local slots with UTC-offset labels.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Locally verified       | Full workspace verification complete.                                                                                            | On 2026-12-21, focused core and starter tests passed 84 tests. `vp run -r test` passed all 6 workspace projects. Core passed 1,000 tests with 24 skipped, and Starter passed 289 with 1 skipped. `vp check` passed across 569 files. The root build coordinator completed all 7 build tasks successfully, including Core, Starter, Create, Paystack, Flutterwave, Min/Max Quantity, and the starter template.                                                                                                                                                                                                                                                                           |
| Hosted CI              | Hourly change not yet checked in hosted CI.                                                                                      | Existing interval code passed PR [#247](https://github.com/TanCommerce/tancommerce/pull/247). Evidence sync PR [#248](https://github.com/TanCommerce/tancommerce/pull/248) passed its required checks and merged as `66c497c98bc59e98b199ebbf1a7c4050894b69c1`. Post-merge CI [50856194574](https://github.com/TanCommerce/tancommerce/actions/runs/50856194574), CodeQL [50856194580](https://github.com/TanCommerce/tancommerce/actions/runs/50856194580), Actions security [50856194548](https://github.com/TanCommerce/tancommerce/actions/runs/50856194548), and release [50857794071](https://github.com/TanCommerce/tancommerce/actions/runs/50857794071) passed on that commit. |
| Provider/host verified | Provider verification is not applicable. External host verification is not established.                                          | The chart makes no provider calls. Local CMS tests do not verify a deployed host's order discovery or authorization callbacks.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Merged                 | Existing daily-through-yearly intervals are merged. The hourly increment remains unmerged.                                       | PR [#247](https://github.com/TanCommerce/tancommerce/pull/247) merged to `origin/main` as `21b1c06d90646da8745230aedcab5fcc51ff0433`. PR [#248](https://github.com/TanCommerce/tancommerce/pull/248) synced the evidence record.                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Released               | Not established.                                                                                                                 | No package publication or clean-install release-artifact verification is claimed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |

## Remaining parity gaps

- The exact hourly interval semantics, time-zone behavior, and daylight-saving
  presentation have not been compared against an executable WooCommerce 11.3.2
  instance. TanCommerce tests cover local dates and daylight-saving transitions,
  but those tests do not establish exact WooCommerce parity.
- WooCommerce weekly reporting follows the WordPress Week Starts On setting.
  TanCommerce currently uses Monday and has no mapped host or CMS preference.
  Ownership and configuration need clarification before claiming configurable
  weekly parity.
- The guide does not fully define exact interval boundaries for every date
  count. TanCommerce's inclusive-day interpretation has local tests but has not
  been compared against a running WooCommerce 11.3.2 instance.
- Comparison values align by interval position. Calendar-bucket behavior for
  leap years and unequal month lengths has not been verified against the
  executable WooCommerce reference.
- Metric, chart type, interval, currency, and visible-period preferences are
  not persisted between visits. WooCommerce documents a saved chart-type
  preference for its dashboard.
- The 366-bucket display cap is a TanCommerce safeguard and excludes longer
  charts that WooCommerce may display. This increment does not close M13, the
  reporting reference rows, or the M08 WooCommerce core parity gate. It makes
  no external-host, production-readiness, or release claim.
