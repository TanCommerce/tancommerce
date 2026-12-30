# M16 product CSV reconciliation

The workspace compares a converted WooCommerce 11.4.1 simple-product CSV
with the corresponding TanCommerce CMS product export. The comparison is
read-only and uses the existing product CSV parser. The source conversion
requires the [WooCommerce REST product reference](https://woocommerce.github.io/woocommerce-rest-api-docs/#product-properties)
and the explicit price and currency checks documented by the converter.

An authenticated CMS staff member with content-read access can call
`tancommerceExportProductsCsv` with an optional `skus` array of one to 100
distinct, exact SKUs. The operation exports only products matching those
SKUs. An ambiguous stored SKU fails the request. Missing SKUs are absent
from the export and are reported by reconciliation. Unsupported product
shapes and omitted fields remain in the export response.

Save the full JSON operation response locally. For multiple batches, save a
JSON array of complete responses with non-overlapping SKU selections. The
expected CSV must contain only the products intended for this comparison.

```sh
node scripts/woocommerce-parity/reconcile-product-csv.mjs --expected products.csv --target cms-export.json
```

The report compares each SKU's represented product and variant fields and
totals regular prices separately by currency in minor units. It reports
missing, different and extra products. A matching subset succeeds only when
there are no extra products, duplicate SKUs, invalid CSV rows, unsupported
products, omitted fields or count discrepancies. Exit 1 indicates a mismatch
or blocked comparison. Exit 2 indicates invalid inputs or options. Protect
all input and output files as merchant data.

## Evidence and limits

A local CMS integration test imports a product, exports the selected SKU
through the staff operation, and compares the result. It also checks denied
access, invalid selection, and the CMS duplicate-SKU guard. Tests cover
mismatches, multiple batches, missing and extra products, omitted data,
invalid exports and CLI outcomes.

The export cannot establish source authenticity, the state of unselected
products, redirects, private media, extension fields, order or refund
integrity, provider settlement, backup restoration, or production cutover.
A successful comparison covers the supplied CSV fields only. Category paths from
reviewed [source mappings](./m16-simple-product-mapping.md#category-mapping)
are compared as ordered path segments. An authorized
host must retain the source snapshot, export evidence, and independent
reconciliation and restore records for a migration claim.

Numeric WooCommerce global identifiers are mapped to the simple-product
variant's GTIN column and compared during reconciliation. Leading zeros are
preserved. Duplicate identifiers and unsupported formats block the conversion.
The importer still matches by SKU. See [simple-product GTIN mapping](./m02-product-csv-gtin.md).
