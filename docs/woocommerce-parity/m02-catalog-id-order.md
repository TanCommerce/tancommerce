# M02 catalog identifier ordering

**WooCommerce reference:** 11.4.1, inspected 2026-12-24  
**TanCommerce candidate:** `codex/m02-catalog-date-sort-20261224`  
**Evidence stage:** locally verified; hosted, post-merge, and released behavior pending

WooCommerce core uses product IDs for deterministic catalog-order tie breaks. Its 11.4.1 `WC_Query::get_catalog_ordering_args()` adds `ID` as a secondary order for date and modified ordering. TanCommerce supports both decimal and opaque CMS document IDs, so the catalog applies a stable shared comparison: decimal IDs use arbitrary-precision numeric order, and opaque IDs use lexical order after decimal IDs.

## Acceptance evidence

- A published catalog with equal-title product IDs `2`, `10`, `9007199254740992`, `9007199254740993`, `opaque-a`, and `opaque-z` returns decimal IDs in numeric order followed by lexical opaque order.
- Equal-price descending results use descending order within decimal and opaque ID groups while keeping the groups stable.
- The test failed before the change because lexical comparison placed `10` before `2`.
- After the change, `vp test --maxWorkers=2 packages/core/tests/catalog-browse.test.ts` passed (10 tests); changed-file `vp check` passed with no warnings or type errors.

## Remaining gaps

This candidate closes only the ID tie-break behavior exercised by these tests. It does not establish date, popularity, or search-relevance parity, CAT-016 completion, M02 completion, or a WooCommerce core parity claim. Hosted CI, post-merge main, representative-host, and released-artifact evidence remain pending.

## Reference

- [WooCommerce 11.4.1 `class-wc-query.php`](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/includes/class-wc-query.php), `WC_Query::get_catalog_ordering_args()`.
