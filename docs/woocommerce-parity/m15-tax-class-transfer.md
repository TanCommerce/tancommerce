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
