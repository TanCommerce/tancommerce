# WooCommerce 11.4.1 shared date package source review

## Source boundary

The plugin-tree census in [`woo-11-4-1-other-source-census.csv`](./woo-11-4-1-other-source-census.csv) is scoped to `plugins/woocommerce`. The [`packages/js/date/src/index.ts`](https://github.com/woocommerce/woocommerce/blob/1a45846da638c3de37a684554d5331a704df73e1/packages/js/date/src/index.ts) file is a shared package at the WooCommerce monorepo root, so it is outside that census. The complete file was compared between the 11.3.2 and 11.4.1 tag trees on 2027-01-01.

| Tag    | Git blob                                   |         Size |
| ------ | ------------------------------------------ | -----------: |
| 11.3.2 | `af9716d363b693b6c35b1ec6f08f3859170276db` | 44,066 bytes |
| 11.4.1 | `4887d985a669c78da00d6ecb430ef6ce42575cd6` | 44,594 bytes |

The changed function is `containsLeapYear(startDate, endDate)`. The 11.4.1 implementation preserves the written calendar year for date-only ISO inputs (`YYYY`, `YYYY-MM`, and `YYYY-MM-DD`) instead of deriving the year through local-time `getFullYear()`. This corrects date-only January 1 values west of UTC. The upstream [11.4.1 regression test](https://github.com/woocommerce/woocommerce/blob/1a45846da638c3de37a684554d5331a704df73e1/packages/js/date/src/test/index.ts) simulates UTC-5 and checks both leap and non-leap date-only years. This test is absent from 11.3.2. Date-time strings, `Date` objects and timestamps retain their previous behavior.

## TanCommerce mapping

This is mapped to inherited WooCommerce parity row REP-02 and M13 period comparison. TanCommerce's `getSalesReportComparisonDateRange` validates a calendar date and uses UTC fields for all range arithmetic and formatting. A January 1 comparison regression test passed under `TZ=America/Los_Angeles`. The scoped result is recorded in [M13 product sales period comparison evidence](./m13-product-sales-period-comparison.md).

This source review establishes the reference change and a local bounded scenario. It does not establish the full WooCommerce date-helper surface, all date filters, host timezone configuration, released behavior, or M13 completion.
