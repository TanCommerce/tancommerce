# Reviewed bundle migration

The [WooCommerce Product Bundles REST reference](https://woocommerce.com/document/bundles-rest-api-reference/)
and the existing [converter](./m14-product-bundles-checkout.md) describe the
source representation. Convert each source product with `importWooProductBundle`
using explicit destination catalog and shipping mappings. Review the resulting
configuration and destination parent price before importing.

A host can enable `productBundlesCms({ authorizeImport })`. The callback must
verify the source-to-destination identity and the staff member's permission
for that destination and every referenced component using trusted host records
and the supplied transaction.
Without the callback the import operations are absent.

1. Create an unpublished bundle parent and verify the component catalog.
2. Submit up to 25 distinct rows with `sourceProductId`, `productId` and
   `bundle` to `tancommercePreviewWooBundleImport` as authenticated CMS staff.
3. Review the result and submit the same rows and its `previewToken` to
   `tancommerceImportWooBundles`. The token detects changed input and grants
   no authority. The host grant is checked again during apply.
4. Review the private configuration and publish the parent separately through
   the normal merchant workflow after a checkout rehearsal.

The importer requires atomic writable storage and collection locks. It checks
the draft parent and published component references, refuses conflicting
configurations, and accepts identical retries without overwriting. It does
not create catalog products, set prices, publish parents or import historical
orders. The host must validate source completeness and map each store's
identities independently.

The [local CMS test](../../packages/core/tests/woo-bundle-import.test.ts)
covers staff denial, host denial, duplicate rows, changed previews, batch
creation, retry and conflicting references. Licensed reference execution,
released-host verification and production cutover remain open.
