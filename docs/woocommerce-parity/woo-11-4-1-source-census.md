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

The [catalog and order diff review](./woo-11-4-1-catalog-diff-review.csv)
records 20 first-pass reviews of hash-verified tagged files covering variation
matching, session writes, order sales, refund previews, social metadata and
currency formatting. Candidate mappings require caller and acceptance review.

The [UCP diff review](./woo-11-4-1-ucp-diff-review.csv) records 23 first-pass
reviews of hash-verified tagged files covering catalog, cart, checkout,
response schemas and request claims. Protocol ownership remains unresolved.
The review does not establish a supported UCP integration.

The [agent readiness diff review](./woo-11-4-1-agent-readiness-diff-review.csv)
records 36 first-pass reviews of hash-verified tagged files. Product checks,
public output, scheduled scans, permissions, telemetry and UCP settings need
separate ownership and acceptance decisions. These candidates do not establish
a supported AI shopping integration.

The [abilities diff review](./woo-11-4-1-abilities-diff-review.csv) records
first-pass reviews of 64 hash-verified tagged files. Domain operations,
authorization, private fields and destructive actions require separate
acceptance and integration ownership decisions. These reviews do not
establish a supported agent interface.

The [notifications diff review](./woo-11-4-1-notifications-diff-review.csv)
records 25 first-pass reviews of hash-verified tagged files covering email
editing, order reviews, push maintenance and stock notifications. Host delivery,
privacy and consent boundaries need separate acceptance.

The [REST and reports diff review](./woo-11-4-1-rest-reports-diff-review.csv)
records 57 first-pass reviews of hash-verified tagged files. It separates
report type annotations from changes to data, access, filters and imports.
Caller and host acceptance remain open.

The [block diff review](./woo-11-4-1-blocks-diff-review.csv) records first-pass
reviews of 69 hash-verified tagged files. The mappings identify underlying
commerce outcomes. WordPress block registration and styling remain host
integration concerns. Caller and visual acceptance remain open.

The [admin settings and editor diff review](./woo-11-4-1-admin-settings-diff-review.csv)
records first-pass reviews of 52 additional hash-verified tagged files. It
separates WordPress and vendor integration details from candidate commerce
behavior. Settings permissions, import cleanup, editor state and tax notices
still require caller and host verification.

The [commerce includes diff review](./woo-11-4-1-commerce-includes-diff-review.csv)
records 53 additional first-pass reviews covering cart, order, product,
privacy, import and email behavior. Candidate mappings require caller review,
including refund limits, variation selection and deferred downloads.

The [include utilities diff review](./woo-11-4-1-includes-utilities-diff-review.csv)
records 26 additional first-pass reviews of catalog, order, import, scheduling
and webhook utilities. Host-specific lifecycle and authorization remain open.

The [remaining source diff review](./woo-11-4-1-src-remaining-diff-review.csv)
records 111 first-pass reviews of the remaining PHP paths. All 614 changed PHP
paths now have a candidate mapping or stated exclusion. This completes first-pass
path classification only. Caller review, capability reconciliation, independent
acceptance, and host verification remain open.

To require first-pass mappings for all changed PHP paths, run
`python3 scripts/reference/woocommerce-11-4-1-source-census.py --require-review`.
The gate checks mapping coverage and uniqueness. Caller behavior, host tests
and parity evidence remain separate.
