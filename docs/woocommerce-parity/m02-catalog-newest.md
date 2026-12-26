# M02 newest-first catalog sorting

WooCommerce 11.4.1 sorts its date order by the product date and ID. The [tagged catalog query](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/includes/class-wc-query.php#L3549) specifies descending order by default. The comparison was inspected on 2026-12-24.

`tancommerce` stores a staff-editable catalog date. New products receive the creation time through the CMS collection hook. Merchants importing products can supply their original date with a time zone. Existing products without a date remain undated until staff supplies one. The catalog puts undated products last and breaks equal dates by descending ID within each ID kind. Decimal IDs precede opaque IDs. Sorting follows visibility, search and filters and precedes pagination.

The starter offers Newest first when the installed catalog advertises support. An older catalog rejects an explicit unsupported request. Dates remain staff fields and are not included in public product projections.

Local CMS acceptance covers date offsets, equal dates, missing dates, drafts, creation, edits and invalid input. Starter tests cover the option and unsupported versions. Hosted checks, independent host verification and installed release evidence remain separate gates. This slice leaves popularity and relevance sorting and the rest of CAT-016 open.
