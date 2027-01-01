# M16 simple-product migration mapping

The local converter maps a supported subset of WooCommerce 11.4.1 and 11.4.2
REST product snapshots to the TanCommerce product CSV format. It performs no
network requests or target writes. The [WooCommerce REST product
reference](https://woocommerce.github.io/woocommerce-rest-api-docs/#product-properties)
and [11.4.2 product source](https://github.com/woocommerce/woocommerce/blob/11.4.2/plugins/woocommerce/includes/abstracts/abstract-wc-product.php)
were checked on 2027-01-02. The WooCommerce 11.4.2 tagged source diff does not
change the product CSV exporter or these mapped product fields.

Use an authorized, locally protected snapshot with `woocommerceVersion`,
`currencyDecimals` and a `products` array. First confirm the source prices
exclude tax and that the selected currency uses two decimal places. These
settings must be established from the source store. The converter does not
infer them from a product.

```sh
node scripts/woocommerce-parity/migration-product-csv.mjs --currency USD --prices-exclude-tax snapshot.json
node scripts/woocommerce-parity/migration-product-csv.mjs --currency USD --prices-exclude-tax --csv snapshot.json > products.csv
```

The default output reports counts and source-ID diagnostics. The CSV option
emits a file only when every product is supported. Exit 1 indicates an empty
or blocked plan, and exit 2 indicates invalid input or options. Protect the
snapshot, report and CSV. An empty redirected file is possible on failure, so
check the exit status before opening the file.

## Supported mapping

- Simple and virtual simple products with unique, stable SKUs and distinct
  valid lowercase slugs of up to 96 characters. Source slugs are preserved using the
  TanCommerce slug column. A missing source slug uses a generated value.
- Published or draft status, name, description, MPN, catalog visibility,
  regular and unscheduled sale prices, tax status and existing tax-class slug.
- Explicit stock tracking, nonnegative quantity, in-stock or out-of-stock
  status, backorders, low-stock threshold, sold-individually, review policy
  and nonnegative catalog position.

Unsupported populated fields block the entire CSV, including unreviewed images,
extension metadata, dimensions, scheduled sales, downloads, relationships
and product types outside the supported subset. Read-only REST
fields are omitted. The converter also rejects duplicate IDs or SKUs,
ambiguous generated slugs, invalid prices, unsupported stock states and
spreadsheet formula prefixes. The importer rejects duplicate and conflicting target slugs. Source IDs are diagnostic only and do not
identify target records.

## Category mapping

When products include the Woo REST `categories` field, supply it as an array
for every product. Add a reviewed mapping for each referenced source category
to the snapshot:

```json
{
  "categoryMappings": [
    {
      "sourceId": 17,
      "sourceName": "Mugs",
      "sourceSlug": "mugs",
      "path": ["Home", "Cups, mugs"]
    }
  ]
}
```

The source ID, name and slug must match the product's category reference.
Paths contain ordered target names, from root to leaf. Duplicate target paths,
inconsistent capitalization, unrepresentable names and unmapped references
block conversion. The CSV importer reuses matching published paths and creates
missing segments. Ambiguous or unpublished existing paths block preview and
import. Review the target hierarchy before importing. The product CSV
reconciliation compares the resulting paths, including names with commas.

Tags use the same source identity check with a single target name. When the
Woo `tags` field is present, supply an array for every product and add
`tagMappings` to the snapshot.

```json
{
  "tagMappings": [
    { "sourceId": 21, "sourceName": "Gift", "sourceSlug": "gift", "targetName": "Gift, wrap" }
  ]
}
```

Ambiguous or unpublished existing tags block preview and import. Missing tags
are created by the CSV importer.

## Shipping classes

The [WooCommerce REST v3 product reference](https://woocommerce.github.io/woocommerce-rest-api-docs/v3.html#product-properties)
and [11.4.2 product REST controller](https://github.com/woocommerce/woocommerce/blob/11.4.2/plugins/woocommerce/includes/rest-api/Controllers/Version3/class-wc-rest-products-controller.php)
describe the source shipping-class fields.

For snapshots with shipping-class references, provide `shipping_class_id` and
`shipping_class` for each product. A zero ID with an empty slug represents no
class. Map each nonzero ID to an existing published TanCommerce shipping class
by its exact reviewed name.

```json
{
  "shippingClassMappings": [{ "sourceId": 8, "sourceSlug": "bulky", "targetName": "Large parcel" }]
}
```

The source ID and slug must agree with the mapping. Missing, duplicate or
unpublished target classes block staff preview and import. The converter does
not create shipping rules. The CMS integration test verifies the stored class
reference and reconciles the exported name.

For reviewed image mappings and host media requirements, see
[product media migration](./m16-product-media-migration.md).

## Import and evidence

Use the existing authenticated staff product CSV preview in the target store.
Review conflicts, tax classes, publication status and the target store's
pricing and tax configuration before authorizing an import. Leave update
existing disabled for a new store. Updates match by SKU and require separate
review of the target records. The existing importer enforces permissions,
atomic storage and SKU checks.

The converter tests pass its output to the actual TanCommerce CSV parser,
including draft, virtual, stock, sale-price, malformed and blocked examples.
A local CMS integration test previews and imports a converted product through
the staff operations, checks the stored product and variant, denies a viewer,
and verifies that a repeat import skips the matching SKU. Target-store import
and source-to-target reconciliation require separate host evidence.

This slice does not map customers, orders, refunds, variations, source URLs,
passwords, payment tokens or extension data. It does not preserve redirects
or prove a restore, provider settlement or production cutover. URL routing and redirects remain the host’s responsibility. M16 remains
open until the complete supported mapping, rehearsal, reconciliation,
permissions and applicable host/provider gates are verified.
