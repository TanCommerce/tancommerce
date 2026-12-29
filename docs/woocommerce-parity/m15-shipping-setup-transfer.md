# Shipping setup transfer

The [WooCommerce shipping zones guide](https://woocommerce.com/document/setting-up-shipping-zones/)
describes zone and method configuration. TanCommerce supports a versioned
transfer of its built-in flat, free, pickup and weight methods and their zones.

Call `tancommerceExportShippingSetup` as CMS staff with read access to the
shipping collections. Supply a stable, unique source `namespace` such as
`my-store-2026`. Save the returned bundle. Use the same namespace for retries
of that source. Choose a different namespace for a different source.

On the target, call `tancommercePreviewShippingSetupImport` with the bundle
and `classMappings`. Each source shipping class referenced by a flat-rate
method must map to one existing target shipping class using
`{ sourceId, targetId }`. Supply an empty array when no classes are referenced.
Review the create and unchanged counts. Call
`tancommerceImportShippingSetup` with the same bundle, mappings and returned
`previewToken` as staff with create access. The import rechecks target records
inside an atomic transaction.

Imports create namespaced records and never overwrite existing records.
Repeating an unchanged import is safe. An edited or deleted imported record
causes a conflict requiring manual reconciliation. The original source records
and unrelated target configuration remain untouched. Class mappings do not
create classes or assign them to products. Review zone order and overlapping
geographies before enabling checkout on the target.

Custom host shipping providers, product class assignments, tax rates and
credentials are outside this transfer. The supported limits are 500 zones,
2,000 methods and 2,000 distinct class mappings. Export rejects unsupported
or inconsistent records rather than silently omitting them.

The [integration test](../../packages/core/tests/shipping-setup-transfer.test.ts)
covers all four built-in method types, authorization, class mapping, invalid
formulas, concurrent retries and changed target records. Independent host and
released-artifact verification remain open.
