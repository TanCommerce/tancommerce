# WooCommerce 11.4.1 PHP source change census

The [11.4.1 delta](./core-11-4-1-delta.md) remains the capability comparison.
This [CSV census](./woo-11-4-1-php-source-census.csv) inventories changed PHP
blobs under `plugins/woocommerce/src` and `plugins/woocommerce/includes`
between [11.3.2](https://github.com/woocommerce/woocommerce/tree/11.3.2/plugins/woocommerce)
and [11.4.1](https://github.com/woocommerce/woocommerce/tree/11.4.1/plugins/woocommerce).
The trees were fetched on 2026-12-26 using the GitHub Git Trees API. Neither
recursive tree response was truncated.

The census contains 159 added, 452 modified and 3 removed PHP paths.
The blob IDs allow reviewers to inspect the exact versions. Candidate IDs are
search hints for the existing capability inventory. Most rows still require
semantic review. `UNCLASSIFIED` means no candidate was identified by the
path rules. Broad family hints such as `TAX` need a specific row decision.
A path can affect multiple capabilities, and multiple paths can implement one
capability. These counts do not change the 163 candidate capability count.

The [platform diff review](./woo-11-4-1-platform-diff-review.csv) covers four additional added or removed platform files.

The [storage and API diff review](./woo-11-4-1-storage-diff-review.csv) covers 24 additional paths including session handling, order storage and REST queries.

The [admin diff review](./woo-11-4-1-admin-diff-review.csv) records a
first-pass review of 25 previously unclassified admin paths. Each tagged
file was fetched and checked against its Git blob hash. The review records
candidate mappings and exclusions for WordPress, unselected vendors and
internal-only changes. Its disposition is a proposal for the capability
matrix. Callers, tests and host behavior still need review. The census marks
these rows `diff-reviewed-caller-review-required` and retains the original
614-path denominator.

The [checkout and shipping diff review](./woo-11-4-1-checkout-diff-review.csv) covers twenty-four additional paths. It records candidate behavior and WordPress or internal exclusions.

Review added and removed files first, then inspect modified files and their
callers for changed behavior. Record each accepted mapping, exclusions and
new capabilities in the versioned parity matrix before freezing the
denominator. Verify JavaScript and block sources, templates, configuration,
external dependencies and behavior exposed by unchanged files separately.
This PHP census does not establish complete source or feature coverage.

To reproduce the CSV with an authenticated GitHub CLI, run

```sh
python3 scripts/reference/woocommerce-11-4-1-source-census.py
```

The script also accepts `--base-tree` and `--target-tree` paths to locally
saved recursive Git tree arrays. The script rejects truncated API responses.
