# M13 category report chart evidence

## Reference and scope

The WooCommerce core comparison baseline is 11.3.2, tag commit
`aada54f1a9169e352e1bb32be99a5949dbafe6d7`, frozen on 2026-12-14. The official
[Categories Report guide](https://woocommerce.com/document/woocommerce-analytics/categories-report/)
and [Analytics guide](https://woocommerce.com/document/woocommerce-analytics/)
were checked on 2026-12-21. WooCommerce documents Items sold, Net sales, and
Orders indicators, selecting a metric for the chart, current and comparison
period data visibility, line and bar chart types, and day/week/month/quarter/year
interval choices based on the selected range. A one-day range also supports
hourly intervals.

This increment adds bounded daily series for the existing category report
summary values. Core derives them from the same host-authorized saved order
records, store-local placement dates, saved pricing snapshots, and recorded
refund allocations as the report. Counts combine currencies. Net sales remain
separate by currency. The chart continues to use whole-store summary totals,
which do not change with category filters or table search. TanCommerce keeps the
report in the TanStack CMS `AdminShell` and uses CMS admin theme tokens for its
chart and controls. No upstream CMS change is required for this bounded slice.

## Implemented behavior

- The category report returns daily whole-store totals by store-local date and
  currency. Each row contains only date, currency, items sold, net sales, and
  order count. It contains no order, customer, payment, or refund identifiers.
- The starter chart supports Items sold, Net sales, and Orders. Items sold and
  Orders combine currencies. Net sales uses a currency selector and never
  combines unlike currencies.
- Staff can switch between line and bar charts and show or hide the current and
  comparison period independently. A comparison period uses the current chart's
  interval positions, while the two date ranges remain visible in the report.
- Quiet days display zero values. A report with incomplete saved sales or refund
  data retains the existing incomplete-data warning. A totals overflow or an
  unavailable report does not render a partial chart as complete.
- Daily charting supports date ranges up to 366 days. A longer range asks staff
  to narrow the date range instead of silently dropping data.
- The chart includes an expandable HTML data table for assistive technology and
  precise values. Its shell, table, surface, text, border, focus, and chart
  colors use TanStack CMS theme variables for light and dark themes.

## Acceptance scenarios

| Scenario                                                                         | Expected outcome                                                                                                                                                         |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Two paid orders on one store-local date contain USD and EUR lines.               | The daily response returns one row per currency with saved tax-exclusive net sales and distinct order counts. The shopper or order IDs are absent.                       |
| An order is placed near midnight UTC and the store timezone is behind UTC.       | The row is grouped under the store-local placement date used by the report.                                                                                              |
| A report range contains a day with no eligible orders.                           | The chart displays zero for that day and keeps later values under their correct dates.                                                                                   |
| Staff switches between Items sold, Net sales, and Orders.                        | The chart and data table change to the selected metric. Counts combine currencies, and net sales stays separated by the selected currency.                               |
| Staff switches between Line and Bar and hides the comparison period.             | The chart type changes, and the comparison series is removed while current-period data remains visible.                                                                  |
| A report has unresolved saved sales or refund allocations.                       | The report retains its incomplete-data warning. The chart only presents available saved totals and makes no completeness claim.                                          |
| A date range is longer than 366 days or chart totals exceed safe integer bounds. | The starter gives an explicit range or unavailable message. It does not display partial values as a complete result.                                                     |
| A request lacks staff access or the host does not authorize an order.            | The report operation is denied or omits the inaccessible order through the existing authorization boundary. No new public chart operation exposes private order records. |

## Evidence state

| Stage                  | State                                                                                | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ---------------------- | ------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Specified              | Complete for this bounded daily chart increment                                      | The official WooCommerce Categories Report and Analytics guides were checked on 2026-12-21. The scenarios cover dates, currency separation, metric selection, period visibility, line/bar mode, incomplete data, range limits, and staff authorization.                                                                                                                                                                                                                                                                                                                                                                                                         |
| Implemented            | Complete for this bounded increment                                                  | Core derives daily totals from the existing authorized order report path. The starter provides metric and chart-type controls, comparison visibility, a currency selector, and an expandable data table.                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Locally verified       | Complete for this increment                                                          | `vp run ready` passed on 2026-12-21. This included package builds, `vp check` with no formatting, lint, or type errors, repository hygiene and relative-link checks, and serial package tests. The core suite passed 997 tests with 24 skipped, the starter suite passed 282 with 1 skipped, the create suite passed 14, Paystack passed 60, and Flutterwave passed 56. Packages without tests exited successfully. Focused chart and screen tests passed 13 tests, the core daily-report tests passed 4, and the starter production build succeeded with a chunk-size advisory above 500 kB and an ineffective chunk-optimization warning for an import cycle. |
| Provider/host verified | Provider verification not applicable. External host verification is not established. | The chart makes no provider calls. Local CMS tests do not verify a separately deployed host's order discovery or authorization callbacks.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Merged                 | Complete for this increment                                                          | [PR #245](https://github.com/TanCommerce/tancommerce/pull/245) merged to `origin/main` at commit `216790a044350563d9945faaf72ff3b9006ad822` on 2026-12-21. [Post-merge main CI](https://github.com/TanCommerce/tancommerce/actions/runs/50838896105), [CodeQL](https://github.com/TanCommerce/tancommerce/actions/runs/50838896182), and [GitHub Actions security](https://github.com/TanCommerce/tancommerce/actions/runs/50838896029) passed on that commit.                                                                                                                                                                                                  |
| Released               | Not established                                                                      | No package publication or clean-install release-artifact verification is claimed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |

## Remaining parity gaps

- This increment is daily-only and caps the range at 366 days. WooCommerce also
  offers hour, week, month, quarter, and year intervals based on range length.
- Comparison values align by interval position. Calendar-bucket behavior around
  leap years and unequal month lengths has not been verified against the
  WooCommerce reference.
- Chart metric, chart type, and currency preferences are not persisted between
  visits. WooCommerce documents a saved chart-type preference for the dashboard.
- This slice does not close M13, the reporting reference rows, or the M08 core
  parity gate. It makes no external-host, production-readiness, or release claim.
