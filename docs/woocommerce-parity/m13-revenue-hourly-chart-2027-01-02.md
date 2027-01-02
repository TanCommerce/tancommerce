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

## Executable WooCommerce 11.4.2 reference

The reference was executed on 2027-01-02 against a disposable local WordPress
store with the official WooCommerce 11.4.2 plugin, MariaDB 11.8, and the store
time zone set to `America/Los_Angeles`. The reproducible WP-CLI fixture is
[`fixtures/woo-11-4-2-revenue-hourly-dst.php`](./fixtures/woo-11-4-2-revenue-hourly-dst.php).
It creates two completed USD orders paid at `2026-11-01 08:15:00Z` and
`2026-11-01 09:15:00Z`, which fall in the two distinct local `01:00` hours on
the Los Angeles fall-back date. It queries the Revenue report with `interval=hour`
and `per_page=100`.

WooCommerce returned 24 interval rows. Both orders and `$30` total sales were
reported in a single `2026-11-01 01` row whose `date_start_gmt` was
`2026-11-01 08:00:00`. The tagged 11.4.2 `TimeInterval` source groups the
`date_paid` field by local `%Y-%m-%d %H`, so the two occurrences of local hour
01 are combined. TanCommerce currently emits two occurrence-specific 01 slots
with their own UTC offsets and counts. That behavior is more discriminating
than the tested WooCommerce output and does not match its repeated-hour row
shape. This difference is recorded as an explicit parity gap. No claim is made
that the TanCommerce output reproduces WooCommerce's DST fall-back grouping.

The fixture intentionally records generated order IDs in its command output.
Its cleanup removes only previous orders carrying its private fixture marker
and the product with its fixture SKU. Run it only in a disposable local store.

## Evidence state

| Stage                     | State                                                | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------------------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Specified                 | Bounded increment specified                          | This document, official WooCommerce Analytics references, local-time and DST acceptance cases, and explicit comparison limits                                                                                                                                                                                                                                                                                                   |
| Implemented               | Candidate implementation present                     | Revenue report operation result, starter Revenue chart data, and local-hour comparison alignment                                                                                                                                                                                                                                                                                                                                |
| Locally verified          | Focused tests and bounded reference execution passed | Core Revenue tests passed 16 tests. Starter Revenue-screen and chart tests passed 27 tests. The broader four-file Revenue chart, screen, metrics, and CSV suite passed 32 tests. Root `vp check` passed with no lint or type findings, and core and starter builds passed. The executable WooCommerce 11.4.2 fixture returned 24 rows and placed both fall-back-hour orders in the same local 01:00 row with `$30` total sales. |
| Provider or host verified | Not applicable to this report increment              | No provider operation is involved. A representative external host was not tested.                                                                                                                                                                                                                                                                                                                                               |
| Merged                    | Not merged                                           | Changes are on the existing main-based parity worktree branch.                                                                                                                                                                                                                                                                                                                                                                  |
| Released                  | Not established                                      | No package publication or released-consumer verification is claimed.                                                                                                                                                                                                                                                                                                                                                            |

## Remaining gaps

The executable fixture covers one WooCommerce 11.4.2 fall-back day and exposes
the repeated-hour grouping difference described above. It does not establish
hourly chart bucket boundaries for every supported time zone, spring-forward
output equivalence, browser-rendered chart equivalence, comparison output
equivalence, Revenue API segmentation by product/category/variation/coupon/
customer type, broader response equivalence, representative-host authorization,
or released behavior. Arbitrary order-status filters and transaction-level order
drill-through are not documented as Revenue API or report requirements. This
increment does not close REP-02, M13, M08, or a WooCommerce core parity claim
gate.
