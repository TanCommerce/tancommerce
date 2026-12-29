# Tax class transfer

The [WooCommerce tax settings guide](https://woocommerce.com/document/setting-up-taxes-in-woocommerce/)
describes additional tax classes and rates. TanCommerce transfers published
additional classes by canonical slug. The standard class is implicit.

As CMS staff, call `tancommerceExportTaxClasses` on the source. On the target,
pass the bundle to `tancommercePreviewTaxClassImport`. Review the counts and
pass the bundle and returned `previewToken` to `tancommerceImportTaxClasses`.
The import requires create and publish permission and atomic storage with
collection locks. Matching classes are retained. Conflicting, draft or deleted
classes require reconciliation. Imports never overwrite existing classes.

After importing classes, use the existing tax rate CSV preview and import
operations. This transfer does not move rate records or change tax policy.
Review rate matching and checkout calculations before enabling the target store.

The [integration test](../../packages/core/tests/tax-class-transfer.test.ts)
covers authorization, changed previews, retries, conflicts and subsequent CSV
validation. Independent host and released artifact verification remain open.

For a WooCommerce 11.4.1 migration, prepare a snapshot containing
`woocommerceVersion` and the REST tax class records in `taxClasses`. Supply a
separate JSON array of `{ "slug": "reduced", "order": 2 }` mappings with the
approved target shipping tax priority for every additional class. The standard
class is excluded.

```sh
node scripts/woocommerce-parity/migration-tax-classes.mjs snapshot.json priorities.json
node scripts/woocommerce-parity/migration-tax-classes.mjs snapshot.json priorities.json --bundle
```

The first command reports validation results. The second writes the import
bundle to standard output when all classes and mappings are valid. Import the
bundle through the staff operations before planning the rate CSV. The planner
rejects duplicate, missing and unused mappings.

Save the result of `tancommerceExportTaxClasses` as a JSON bundle and reconcile it
against the source snapshot and priority mappings.

```sh
node scripts/woocommerce-parity/reconcile-tax-classes.mjs snapshot.json priorities.json target.json
```

The command reports missing, changed and unexpected classes and exits with a
failure status when the exports differ.
