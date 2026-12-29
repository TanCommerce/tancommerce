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
records in CMS and rerun the check before making corrections. It does not
modify records, regenerate database indexes, clear caches or perform privacy
erasure. CMS owns its storage indexes. Hosts must coordinate storage migrations
and resolve uniqueness conflicts before enabling checkout.

The [tests](../../packages/core/tests/catalog-integrity.test.ts) cover
authorization, stored records, duplicate identifiers, relationship failures and
response bounds. HTTP and typed-client validation are covered by the
[transport tests](../../packages/core/tests/marketplace-transport-parity.test.ts).
Host and released-artifact verification remain open.
