# M13 category report week-start evidence

## Reference and scope

The comparison baseline is WooCommerce core 11.3.2, tag commit
`aada54f1a9169e352e1bb32be99a5949dbafe6d7`, frozen on 2026-12-14. The current
official [Analytics guide](https://woocommerce.com/document/woocommerce-analytics/)
and [Categories Report guide](https://woocommerce.com/document/woocommerce-analytics/categories-report/)
were checked on 2026-12-21. WooCommerce documents that weekly date ranges and
report intervals use WordPress Settings > General > Week Starts On. The
documented Categories report includes weekly chart intervals.

This increment makes TanCommerce category chart week grouping configurable.
It does not change the report date basis, order inclusion, report data, other
report families, or the upstream TanStack CMS API.

## Ownership and dependencies

- `tancommerce` owns the per-store `week_start` value in the private
  `store_settings` collection. Values are integer day indexes from Sunday `0`
  through Saturday `6`. A missing value defaults to Monday `1`.
- `tancommerce` provides authenticated staff GET and revision-checked POST
  operations. Writes use a collection lock and atomic transaction. Shopper,
  agent, API-key-scoped, and collection-scoped sessions cannot change the value.
- The starter exposes the choice in its Store calendar admin route and passes
  the returned preference to the category chart. The route is registered using
  the existing CMS plugin definition and `AdminShell` provisions.
- The category report and chart are prerequisites. No provider work is
  involved. No upstream CMS contribution is needed for this preference or UI.
- The preference is not synchronized with WordPress or host application
  settings. Host-specific ownership or cross-system synchronization remains
  outside this increment.

## Acceptance scenarios

| Scenario                                                                                                        | Acceptance result                                                                                                                                   |
| --------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| An older store has no saved preference.                                                                         | Staff read and category-report responses return Monday, index `1`.                                                                                  |
| Authorized staff changes the value to Sunday or Saturday.                                                       | The private setting is saved atomically, its revision advances, and weekly chart buckets begin on the selected day.                                 |
| Staff submits an old revision after another change.                                                             | The write fails with a conflict and preserves the current value.                                                                                    |
| An anonymous visitor, shopper, agent, scoped API key, or collection-scoped session reads or writes the setting. | Core denies access and does not expose or mutate the preference.                                                                                    |
| A write contains a non-integer, out-of-range, string, null, or additional input.                                | Input validation rejects it and leaves storage unchanged.                                                                                           |
| The selected date range crosses a month/year boundary with Sunday, Monday, or Saturday as its week start.       | Daily totals map to the expected UTC calendar bucket starts, and quiet buckets remain zero. Rows outside the selected date range do not contribute. |

## Evidence state

| Stage                        | State                                                                           | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ---------------------------- | ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Specified                    | Complete for this bounded increment                                             | WooCommerce references and the acceptance scenarios above.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Implemented                  | Complete on `origin/main`                                                       | Core private setting, staff operations, store-settings validation, report response field, starter setting screen, chart bucketing, and navigation, merged by PR [#251](https://github.com/TanCommerce/tancommerce/pull/251).                                                                                                                                                                                                                                                                                                                                                                                                              |
| Locally verified             | Full workspace readiness passed on 2026-12-21                                   | `vp run ready` passed. Core had 1,002 passing tests and 24 skipped, Creator had 14 passing tests, Starter had 292 passing tests and 1 skipped, Paystack had 60 passing tests, and Flutterwave had 56 passing tests. The Min/Max Quantity package currently has no test files. `vp check` found no warnings, lint errors, or type errors across 575 files. The Core and Starter builds passed. `test:publint` passed for all five packages and `test:dts` found no dangling declarations. The focused setting, chart, loader, and screen tests also passed.                                                                                |
| Hosted CI                    | PR checks passed                                                                | PR [#251](https://github.com/TanCommerce/tancommerce/pull/251) passed both Core test shards, quantity-rule concurrency, workspace verification, docs, changeset, readiness, CodeQL analysis, CodeQL, and Actions security. The workflow runs are [CI 50876360451](https://github.com/TanCommerce/tancommerce/actions/runs/50876360451), [CodeQL analysis 50876360513](https://github.com/TanCommerce/tancommerce/actions/runs/50876360513), [CodeQL 157036987743](https://github.com/TanCommerce/tancommerce/runs/157036987743), and [Actions security 50876360540](https://github.com/TanCommerce/tancommerce/actions/runs/50876360540). |
| Provider/host verified       | Not applicable to payment providers; external host verification not established | This is a local report preference with no provider call. The report still depends on host order discovery and authorization callbacks, which were not exercised against a deployed host.                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| WooCommerce runtime compared | Not established                                                                 | No executable WooCommerce 11.3.2 instance was used to compare the first-day boundaries or interval presentation.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Merged                       | PR #251 merged to `origin/main`; post-merge checks pending                      | Merged on 2026-12-21 as `2520c99ab11e28c506fb853dececff7c54ec7b96`. Main CI [50878144981](https://github.com/TanCommerce/tancommerce/actions/runs/50878144981), CodeQL [50878144938](https://github.com/TanCommerce/tancommerce/actions/runs/50878144938), and Actions security [50878145122](https://github.com/TanCommerce/tancommerce/actions/runs/50878145122) were still running when this evidence update began.                                                                                                                                                                                                                    |
| Released                     | Not established                                                                 | No package publication or release artifact has been verified.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |

## Known limitations

- This is configurable week grouping, not category-report parity. The broader
  chart still has interval threshold, date comparison, category report, and
  visualization gaps recorded in the [chart evidence](m13-category-report-chart.md).
- TanCommerce uses a private commerce setting. It does not write WordPress
  settings or automatically inherit a host application's preference.
- Local tests verify Sunday, Monday, and Saturday examples plus the accepted
  value range. They do not prove executable WooCommerce equivalence for all
  seven days or date-range edge behavior.
- There is no provider or deployment evidence, and no broad M13 or WooCommerce
  core parity claim follows from this increment.
