# M16 tax-rate migration preview and reconciliation

The [WooCommerce v3 tax-rate API](https://developer.woocommerce.com/docs/apis/rest-api/v3/taxes/)
documents location lists, rate, class, priority, compound and shipping flags,
and query order. The [tax setup guide](https://woocommerce.com/document/setting-up-taxes-in-woocommerce/)
documents the ten-column CSV. These sources were checked on 2026-12-28.
The source snapshot must identify WooCommerce 11.4.1. This tool uses the existing
TanCommerce tax CSV serializer and parser and performs no store writes.

## Plan

Supply a protected JSON snapshot with `woocommerceVersion` and `taxRates`
containing complete Woo REST tax objects. Supply a JSON array of the target's
published additional tax-class slugs as the second file. The standard class
maps to the empty TanCommerce class and is omitted from that array.

```sh
node scripts/woocommerce-parity/migration-tax-csv.mjs source.json classes.json
node scripts/woocommerce-parity/migration-tax-csv.mjs source.json classes.json --csv > rates.csv
```

Exit 0 indicates a complete CSV plan. Exit 1 indicates unmapped records or
an empty plan. Exit 2 indicates invalid input or options. Check the exit status
before using the output. The plan rejects unknown classes, duplicate IDs,
unsupported precision, malformed locations and nonzero Woo query order.
The target CSV has no independent query-order field. The source must be reviewed
for overlapping rates and priority ties before import. Field equivalence alone
does not establish identical tax calculations.

The host must independently verify published classes and use the existing
staff-authorized tax CSV preview and import operations. Set `deduplicate: true`
on `tancommerceImportTaxRateCsv` to retry the exact same CSV safely. The first
call reports created rows in `count` and zero in `unchanged`. A retry reports
zero created and the number of unchanged rows. A changed or deleted imported
rate causes a conflict and rolls back the transaction. The mode requires
collection locking and atomic storage.

The digest covers the exact CSV text. A changed file is a new import, and
identical files share an import identity within the store. This mode does not
detect equivalent rates imported by another method or update existing rates.
Reconcile existing rates and take a backup before any separately authorized
import. Protect source, CSV and export files as merchant data.

## Reconcile

After an authorized import, collect the complete authenticated
`tancommerceExportTaxRates` response into a local JSON file. Then run

```sh
node scripts/woocommerce-parity/reconcile-tax-rates.mjs source.json classes.json target.json
```

The comparison checks all ten CSV fields as a multiset, including duplicate
multiplicity. Location list ordering is ignored. It reports counts and
differences without printing tax names or locations. A mismatch exits 1
and invalid input exits 2. A match exits 0.

## Evidence and limits

The automated tests exercise the actual CSV parser and serializer, class
mapping, precision and ordering rejection, formula rejection, duplicate
multiplicity and mismatched exports. Run

```sh
node --test scripts/woocommerce-parity/migration-tax-csv.test.mjs scripts/woocommerce-parity/reconcile-tax-rates.test.mjs
vp test --maxWorkers=2 packages/core/tests/tax-rate-csv-ops.test.ts
```

The CMS integration test plans two rates, previews and imports them through
staff-authenticated operations, exports the stored records and reconciles the
export. It also checks that a mismatched export count fails. This is a local
CMS test, not a production host observation.

On 2026-12-28, the tax CSV operation suite passed all 13 tests against both
PGlite and a disposable PostgreSQL 17 instance. The suite includes simultaneous
identical imports, edited-rate conflicts and missing-lock rejection. The
PostgreSQL run used `TANCOMMERCE_TEST_POSTGRES_URL` with
`vp test --maxWorkers=1 packages/core/tests/tax-rate-csv-ops.test.ts`.
The temporary database was stopped and removed afterward.

This is local planning and supplied-export comparison. It cannot authenticate
the files or prove completeness, source-to-target IDs, precedence or checkout
calculation equivalence. No live import, target host verification, rollback
or cutover is performed. Tax settings, automated tax services and historical
order tax amounts require separate mapping and verification.
