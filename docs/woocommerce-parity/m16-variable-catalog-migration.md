# M16 variable catalog migration

The [WooCommerce product](https://woocommerce.github.io/woocommerce-rest-api-docs/#product-properties)
and [variation](https://woocommerce.github.io/woocommerce-rest-api-docs/#product-variation-properties)
REST representations are mapped to TanCommerce's native product, variant,
attribute and attribute-value collections. This bounded tool targets 11.4.1.

Prepare a protected manifest using the [fixture](../../scripts/woocommerce-parity/fixtures/variable-catalog.json).
Map each source attribute and option to an existing, published CMS attribute
and value. Confirm the source price basis and currency precision. The source
must contain all variations referenced by each parent.

```sh
node scripts/woocommerce-parity/migration-variable-catalog.mjs /protected/manifest.json
```

Exit 0 produces a `request` with `apply: false`. Exit 1 blocks the entire
plan and exit 2 indicates invalid input. Review the plan and existing target
records. Submit the request to the authenticated CMS operation
`tancommerceImportVariableCatalog` for a preview. A separately authorized
staff member can set `apply: true` to create the mapped records. The operation
requires staff create and publish access, published attribute values, writable
atomic storage and collection locks. It checks SKU and slug conflicts, validates
term ownership and rejects equally ranked overlapping selections.

The source key must remain stable for the same source store. Retrying the same
request returns the existing mappings without writing. Editing an imported
record or changing the variant set blocks a retry for manual reconciliation.
The operation creates records only and never updates an existing catalog.

The converter supports explicit and wildcard variation selections, mapped default
choices, variation MPN text, whole-day sale schedules, per-variant and parent-managed stock, backorders
and virtual flags. Parent-managed variations must explicitly report `manage_stock`
as `parent` and match the parent’s quantity, backorder policy and stock status.
Mixed independent variations retain their own stock. Ambiguous inherited values
are blocked for review.
Visible, non-variation attributes are mapped to published descriptive values.
They appear on the starter product page and do not become variation choices.
Map each source attribute and option to a published target identity. Hidden
attributes and unmapped values remain unsupported. A missing or unpublished
target value blocks the import or public projection.

It preserves optional parent SKUs separately from variation SKUs. Parent and
variation SKU conflicts in the import batch or existing catalog block the
import. The simple-product CSV importer also rejects a SKU assigned to a
variable parent. Parent SKUs are searchable in the public catalog.

For scheduled variation sales, provide `options.timeZone` as the source
store's IANA time zone. Each supplied local timestamp must have a matching GMT
timestamp and represent the start or end of a whole local day. The target
store time zone must match. Partial-day schedules, missing GMT values and
ambiguous boundaries are blocked. The [WooCommerce 11.4.1 CSV importer](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/includes/import/class-wc-product-csv-importer.php)
defines the date-only end-of-day convention. The [REST variation properties](https://woocommerce.github.io/woocommerce-rest-api-docs/#product-variation-properties)
describe the local and GMT fields.

It blocks downloads, unmapped media,
unmapped attributes and other unsupported populated fields. The host must verify
source completeness, attribute identities, storefront selection and target
exports. The operation does not migrate orders or authorize cutover.

## WooCommerce CSV input

The [CSV planner](../../scripts/woocommerce-parity/migration-variable-csv.mjs)
converts a bounded WooCommerce 11.4.1 variable-product export to the same
staff-only import request. Start with the [manifest](../../scripts/woocommerce-parity/fixtures/variable-csv-manifest.json)
and its [CSV](../../scripts/woocommerce-parity/fixtures/variable-catalog.csv).

```sh
node scripts/woocommerce-parity/migration-variable-csv.mjs /protected/manifest.json
```

Set `csvPath` relative to the manifest. Supply the source store's product IDs,
slugs and complete variation ID lists in `sourceProducts`. Each mapping must
also identify whether the source attribute is a variation and whether it is
global using `variation` and `sourceGlobal`. Verify these from the source
store before previewing. Confirm the currency precision and exclusive price
basis in `options`. Parent links may use the exported SKU or `id:123`.

The planner preserves MPN text, parent SKUs, explicit and wildcard selections,
defaults, supported stock and virtual flags. Whole-day variation sales use
`options.timeZone` and require a matching target store time zone. Date-only
end values include the entire local day. Partial-day schedules and parent
sale schedules remain unsupported. The planner rejects unknown populated
fields, missing or ambiguous links and incomplete inventories. It requires
English column headings and the listed fields in the
example. Review the output, then use the same authenticated preview and apply
workflow as the REST planner. This tool handles creation only. It does not
update existing products or export variable products from TanCommerce.

The [WooCommerce CSV guide](https://woocommerce.com/document/product-csv-importer-exporter/)
and [11.4.1 exporter](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/includes/export/class-wc-product-csv-exporter.php)
define the source format. The importer still requires a unique SKU for each
variation. CSV does not establish source completeness or target host readiness
on its own. The [executable WooCommerce check](./m16-variable-csv-export.md)
also verifies a variation sale across the New York spring daylight-saving
transition using WooCommerce 11.4.1.

## Reconciliation

Save a protected observation alongside the planner inputs as `targets`.
Include an opaque `evidenceRef`, a UTC ISO `observedAt` with milliseconds,
and arrays of `attributes`, `terms` and `products`. Attribute entries contain
`id`, `name` and `published`. Terms also contain their `attribute` ID.
Each product contains `sourceId`, `productId`, the native `document` and
`variants` with `sourceId`, `variantId` and native `document`. Read the
documents and identities through an authorized host session.

```sh
node scripts/woocommerce-parity/reconcile-variable-catalog.mjs /protected/manifest.json
```

The comparison checks the mapped field projection, identities, attribute
ownership and exact variant set. It blocks configured unsupported target
fields. Exit 0 means the supplied observations match, exit 1 means blocked,
and exit 2 means invalid input. The tool cannot authenticate observations or
prove the completeness of the host export. It never authorizes cutover.
The [combined rehearsal](./m16-rehearsal-report.md) can consume the same
observations with explicit catalog bindings.

The [CMS integration tests](../../packages/core/tests/variable-catalog-import.test.ts)
exercise the converter, staff authorization, native writes, exact and wildcard
selection, retries and conflict cases. The
[planner tests](../../scripts/woocommerce-parity/migration-variable-catalog.test.mjs)
cover rejected mappings and unsupported source fields.

On 2026-12-28 the five CMS integration cases passed with local PGlite and
with a disposable PostgreSQL 17 instance. This includes concurrent retries and
the read-back comparison. This is local verification. A production host still
needs its own authorization, storefront, backup and restore checks.

The [WooCommerce product editor](https://woocommerce.com/document/managing-products/product-editor-settings/)
describes SKUs as unique across products and variations. The bounded migration
checks this constraint on import. General CMS edits still require merchant
review for duplicate SKUs. On 2026-12-29 the variable import and product CSV
suites passed with both PGlite and a disposable PostgreSQL 17 instance. They
cover parent SKU persistence, search, retry and collision rejection. The
planner and reconciliation tests also passed. Host verification remains
required.

## Low-stock thresholds

The REST and CSV planners preserve explicit product and variation
`low_stock_amount` values, including zero. An absent or null value inherits
the native product or store threshold. The CMS operation stores the product
override and the variation override separately. Reconciliation compares
both values and rejects unexpected enabled overrides.

The [WooCommerce 11.4.1 threshold lookup](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/includes/wc-stock-functions.php)
uses the variation value, then the parent value, then the store setting.
Verify the destination store threshold and notification settings separately.

## Reviewed product and variation media

The REST planner accepts the same `imageMappings` as the
[product media migration](./m16-product-media-migration.md). Supply the mappings
in the source snapshot. Parent `images` retain their primary and gallery order.
A variation's `image` may identify one reviewed asset or be null. The importer
accepts public CMS media paths only. It never downloads source URLs.

For CSV, supply `imageMappings` at the manifest root and include an Images
column with exact source URLs. Parent rows may contain an ordered list.
Variation rows may contain one URL. Duplicate source URLs in the mapping,
unmapped URLs and multiple variation images block the plan. CSV does not carry
alt text. Verify the source alt and destination asset metadata independently
before attesting the mapping.

The staff-only operation writes native image fields and checks them on retry.
Reconciliation compares the ordered parent gallery and each variation image,
including unexpected images when the source has none. The host must verify
actual asset availability and accessibility metadata. This workflow does not
transfer files or establish production asset availability.

## Recommendations between variable products

The [WooCommerce 11.4.1 CSV exporter](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/includes/export/class-wc-product-csv-exporter.php#L475-L486)
uses a linked product's SKU or an `id:` reference. The REST product fields
`upsell_ids` and `cross_sell_ids` contain source product IDs. These references
were checked on 2026-12-31.

Include each field for every variable parent if it appears anywhere in the
REST snapshot. Use an empty array for a verified absence of links. The CSV
planner accepts Upsells and Cross-sells on parent rows and resolves exact
SKUs or `id:123` references against the export. It rejects ambiguous,
missing, self-referencing and duplicate links, including variation links.

The bounded import supports links between variable parents in the same batch.
The staff operation creates the products and variations first, then writes
their native product relations in the same transaction, including cycles.
An identical retry checks the saved relations and revisions. Reconciliation
compares the ordered destination IDs against the source mappings. Links to
simple products, external batches or other product types require a separate
reviewed migration and currently block the plan. Verify actual storefront
recommendations on the destination host before claiming equivalence.

### Reviewed simple-product targets

To link a variable product to an already migrated simple product, include
`linkedProducts` in the source manifest. Each entry contains the Woo source
`id`, `type: "simple"`, `status: "publish"`, exact `sku`, and the reviewed
CMS `targetProductId`. Verify the source identity and SKU against the source
store and the destination mapping before submitting the preview.

The staff operation checks the target is a published simple product with one
published variant and the unique matching SKU. It repeats the checks on retry.
The CSV planner accepts the same manifest entries and resolves exact SKUs or
source IDs. A source reference that also matches a CSV row is ambiguous and
blocks conversion.

For reconciliation, include `targets.linkedProducts` with one observation per
mapping. Each contains `sourceId`, `productId`, the product `document`, and a
`variants` array containing the variant `document`. The comparison verifies
product type, publication, variant ownership and SKU. Capture these records
from the authorized destination host. The source-to-target identity attestation
and storefront verification remain the operator's responsibility.

For the reverse direction, the simple-product CSV planner accepts reviewed
published variable parent records in `linkedProducts` with `id`,
`type: "variable"`, `status: "publish"`, and the exact parent `sku`.
The staff CSV importer resolves that SKU to one published variable parent.
Variation SKUs and ambiguous matches are rejected. Import and verify the
variable product first. Grouped-product children remain limited to simple
products. Links to other product types remain unsupported.
