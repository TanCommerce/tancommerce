# M16 local restore rehearsal

Run `vp test --maxWorkers=2 packages/core/tests/migration-restore-rehearsal.test.ts`
after preparing the pinned CMS dependencies. The test creates an isolated
PGlite store in a temporary directory, closes it, copies the closed store
to a backup, and restores that backup into a separate directory. It reopens
the restored store and checks the product, variant stock and price, private
order, and recorded refund ledger. It also verifies that the order remains
unavailable to a public reader and that the original store can still be opened.
Temporary files are removed after the test.

This is local fixture evidence for a closed PGlite database only. It does not
exercise a live PostgreSQL backup, point-in-time recovery, object storage,
provider records, host secrets, or a production cutover. A representative
host must independently rehearse its own backup and restore procedure,
reconcile its source and target data, and retain the resulting evidence before
making a migration claim.

Run `vp test --maxWorkers=2 packages/core/tests/migration-catalog-tax-restore.test.ts`
after preparing the pinned CMS dependencies to rehearse a bounded WooCommerce
11.4.1 catalog and tax migration. The test converts source fixtures, imports
through authenticated CMS operations, including a mapped additional tax class,
restores a closed PGlite store, retries
both imports without creating duplicates, and reconciles the restored product
and tax exports against the source. The class export is reconciled against
the source and approved shipping tax priorities. It checks
that anonymous imports and exports are denied and that public reads redact
the restored tax rate's protected fields. The original store is reopened and
checked independently.

This rehearsal covers one simple product, one standard tax rate and one additional class and rate. It does not
verify order or customer migration, extensions, live provider state, or a
production backup and cutover.
