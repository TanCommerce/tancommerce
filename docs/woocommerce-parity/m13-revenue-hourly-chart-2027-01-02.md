# M13 Revenue chart hourly intervals

## Reference and scope

This increment is compared with WooCommerce 11.4.2 at release commit
`be97282db145812d98dc439275117fd295b496bc`. The official
[Analytics guide](https://woocommerce.com/document/woocommerce-analytics/)
says dashboard charts use the report interval options. The official
[Revenue report guide](https://woocommerce.com/document/woocommerce-analytics/revenue-report/)
describes Revenue table grouping by day or week. The table documentation does
not establish the full hourly Revenue chart response or rendered output.

## Implemented behavior

- A one-calendar-day Revenue query with day grouping returns local hourly slots
  alongside its existing totals and daily rows.
- Slots use the configured store time zone. Repeated local hours remain separate
  and include their UTC offsets. Spring-forward days omit the nonexistent hour.
- Sale amounts use the selected Revenue date basis. Recorded refund components
  use the refund event timestamp and are placed in that local hour.
- Empty hours are represented for currencies observed in the report. An empty
  report has no currency rows because no amount currency can be inferred.
- The starter offers the hour chart interval for one-day ranges. Comparison
  values align by local-hour occurrence, keeping a missing DST hour from
  shifting later comparison values.

## Acceptance evidence

| Scenario                                                               | Expected result                                                                                 | Local evidence                                               |
| ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| A fall-back date repeats 01:00                                         | Both slots are returned in timeline order with distinct offsets and their own order counts      | `packages/core/tests/revenue-report.test.ts`                 |
| A spring-forward date skips 02:00                                      | The report returns 23 local-hour slots and no 02:00 slot                                        | `packages/core/tests/revenue-report.test.ts`                 |
| A one-day starter Revenue report is displayed                          | The chart interval selector offers Hour and the SVG shows its local UTC-offset labels           | `packages/starter/tests/revenue-report-screen.test.tsx`      |
| Current and comparison dates have different DST offsets or hour counts | Comparison amounts align by the same local-hour occurrence and never shift after a missing hour | `packages/starter/tests/category-sales-report-chart.test.ts` |
| A report uses a multi-day range or a non-day report interval           | No hourly slot collection is emitted                                                            | `packages/core/tests/revenue-report.test.ts`                 |

## Evidence state

| Stage                     | State                                   | Evidence                                                                                                                                                                                                                                                                   |
| ------------------------- | --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Specified                 | Bounded increment specified             | This document, official WooCommerce Analytics references, local-time and DST acceptance cases, and explicit comparison limits                                                                                                                                              |
| Implemented               | Candidate implementation present        | Revenue report operation result, starter Revenue chart data, and local-hour comparison alignment                                                                                                                                                                           |
| Locally verified          | Focused tests passed                    | Core Revenue tests passed 16 tests. Starter Revenue-screen and chart tests passed 27 tests. The broader four-file Revenue chart, screen, metrics, and CSV suite passed 32 tests. Root `vp check` passed with no lint or type findings, and core and starter builds passed. |
| Provider or host verified | Not applicable to this report increment | No provider operation is involved. A representative external host was not tested.                                                                                                                                                                                          |
| Merged                    | Not merged                              | Changes are on the existing main-based parity worktree branch.                                                                                                                                                                                                             |
| Released                  | Not established                         | No package publication or released-consumer verification is claimed.                                                                                                                                                                                                       |

## Remaining gaps

TanCommerce's local DST behavior is not evidence of WooCommerce output
equivalence. No executable WooCommerce 11.4.2 hourly Revenue fixture or browser
comparison was run. The increment does not establish hourly chart bucket
boundaries for every supported time zone, comparison output equivalence, report
filters, broader Revenue API parity, representative-host authorization, or
released behavior. It does not close REP-02, M13, M08, or a WooCommerce core
parity claim gate.
