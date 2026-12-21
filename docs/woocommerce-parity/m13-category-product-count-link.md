# M13 category product-count link evidence

## Reference and boundary

The core reference remains WooCommerce 11.3.2 at tag commit
`aada54f1a9169e352e1bb32be99a5949dbafe6d7`, frozen on 2026-12-14. The official
[Categories Report guide](https://woocommerce.com/document/woocommerce-analytics/categories-report/)
was checked on 2026-12-21. It says selecting either a category name or its
product count opens the Categories report filtered to that category.

This increment adds the product-count link to the existing M13 category report
in `@tancommerce/starter`. It reuses the report route and filter builder. The
core operation, stored records, host authorization callback, and query
boundaries remain unchanged. The starter continues to use TanStack CMS
`AdminShell` and `AdminDataTable`. No upstream CMS change is needed.

## Implemented behavior

- Each visible category row's product count links to the category-filtered
  report for that row.
- The accessible link name includes the category and the count with the
  appropriate singular or plural form.
- The link carries the report date range, comparison mode, category-name search,
  selected comparison IDs, page size, sort field, and direction. It replaces
  the active category filter with the clicked row's category. It starts the
  filtered view from its first page, matching the existing category-name link.
- Category rows remain separated by currency. Counts link to the same category
  filter for each currency row, as the current report exposes category-and-
  currency rows.

## Acceptance scenarios

| Scenario                                                                                                                                                                         | Expected outcome                                                                                                                                                                     |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Staff selects the product count for `Ceramics` while a date range, previous-year comparison, category-name search, selected comparison category, sort, and page size are active. | The link opens `/admin/category-sales-report` with the `Ceramics` category ID and preserves the date range, comparison mode, search, comparison IDs, sort, direction, and page size. |
| A category row has one product.                                                                                                                                                  | The product-count link's accessible name uses `1 product` and includes the category name.                                                                                            |
| A category row has two products.                                                                                                                                                 | The product-count link's accessible name uses `2 products` and includes the category name.                                                                                           |
| Staff follows either the category name or its product count.                                                                                                                     | Both controls open the same category-filtered report view. The server still applies the existing staff and tenant authorization.                                                     |

## Evidence state

| Stage                  | State                                                                                | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ---------------------- | ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Specified              | Complete for this increment                                                          | WooCommerce 11.3.2 and the official Categories Report guide checked 2026-12-21. The scenarios cover link destination, preserved report state, singular and plural accessible names, and the unchanged authorization boundary.                                                                                                                                                                                                                                                                                                                                                                               |
| Implemented            | Complete and merged to `origin/main`                                                 | The starter table's Products cell is a link using the existing `reportHref` builder. The product count is unchanged. PR [#243](https://github.com/TanCommerce/tancommerce/pull/243) merged at `b5d7a7f033d6f17c6c0a4317abffbf1a3d5ce75e`.                                                                                                                                                                                                                                                                                                                                                                   |
| Locally verified       | Passed focused UI coverage and the full starter suite                                | `packages/starter/tests/admin-category-sales-report-screen.test.tsx` passed 8 tests after the change. It checks the category ID, date range, comparison mode, search, comparison IDs, sort, direction, page size, and singular and plural link names. The full starter suite passed 277 tests with 1 skipped at `--maxWorkers=1`. The starter build passed with an existing chunk-size advisory. Targeted `vp check`, the full-repository `vp check --fix`, hygiene, and Markdown link checks passed. Changesets status reported no packages to bump because the starter is ignored for package versioning. |
| Hosted CI              | Passed on the final PR head                                                          | All required PR checks passed on `7abf3ee8e181f6ac2bbdb6142a3e0de1895a37b7`, including both core test shards, quantity-rule PostgreSQL concurrency, workspace verification, docs, changeset, analyze, CodeQL, zizmor, and the ready gate. Run [50823370158](https://github.com/TanCommerce/tancommerce/actions/runs/50823370158). The first run failed workspace formatting; `vp check --fix` corrected the evidence table and the rerun passed.                                                                                                                                                            |
| Provider/host verified | Provider verification not applicable. External host verification is not established. | The report makes no provider calls. The test uses the existing local CMS session fixture and does not verify a separately deployed host.                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Merged                 | Merged                                                                               | PR [#243](https://github.com/TanCommerce/tancommerce/pull/243) merged to `origin/main` on 2026-12-21 at `b5d7a7f033d6f17c6c0a4317abffbf1a3d5ce75e`.                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Released               | Not established                                                                      | No package publication or release-artifact verification is claimed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |

## Remaining parity gaps

This increment closes the product-count link behavior only. It does not add the
category report chart or its metric, interval, chart-type, and period-visibility
controls. Persistent per-user column visibility and background emailed CSV
exports also remain open. It does not close M13 or the M08 WooCommerce core
parity gate.
