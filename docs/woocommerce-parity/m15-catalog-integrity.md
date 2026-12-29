# Catalog integrity diagnostics

The [WooCommerce system tools guide](https://woocommerce.com/document/understanding-the-woocommerce-system-status-report/tools/)
describes maintenance tools including lookup regeneration and cache cleanup.
TanCommerce stores catalog records in CMS collections. Its staff-only
`tancommerceGetCatalogIntegrity` operation reads those records and reports
relationship and SKU issues for operator investigation.

The operation checks product and variant SKUs, duplicate identifiers across
variable parents and variants, missing or unpublished parents, and published
variable products without published variants. An unassigned draft variant can
be intentional. Issue codes identify records without returning SKU values.
The report includes counts and indicates when its 1,000-issue response is
truncated. Each collection is limited to 5,000 records. Larger collections
return a conflict without a partial report.

The scan is observational and may reflect concurrent catalog edits. Review
records in CMS and rerun the check before making corrections. The report does not
modify records, regenerate database indexes, clear caches or perform privacy
erasure. CMS owns its storage indexes. Hosts must coordinate storage migrations
and resolve uniqueness conflicts before enabling checkout.

The [tests](../../packages/core/tests/catalog-integrity.test.ts) cover
authorization, stored records, duplicate identifiers, relationship failures and
response bounds. HTTP and typed-client validation are covered by the
[transport tests](../../packages/core/tests/marketplace-transport-parity.test.ts).
Host and released-artifact verification remain open.

## Unpublishing selected variants

Staff with variant update and publish permissions can call
`tancommercePreviewOrphanVariantUnpublish` with up to 100 unique
`variantIds`. Each selected variant must currently be published and lack a
published parent. Review the returned IDs, then call
`tancommerceUnpublishOrphanVariants` with those IDs and the `previewToken`.
The operation rechecks the records under collection locks and unpublishes the
variants in an atomic transaction. It preserves their data and does not delete
or reassign records.

A changed variant, a newly published parent, a pending authoring change or an
invalid token prevents the operation. An already unpublished variant requires
a fresh investigation. Staff can restore publication through the normal CMS
editor after correcting the parent. The tests cover authorization, stale
previews, concurrent attempts and persisted results.
