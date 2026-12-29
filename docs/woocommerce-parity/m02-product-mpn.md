# M02 product MPN and CSV increment

## Reference and scope

The comparison reference is WooCommerce 11.4.1, released 2026-12-17. Official
documentation and tagged source were checked on 2026-12-23. WooCommerce 11.4
adds a product and variation MPN property, maps the `MPN` product CSV column,
and includes MPN in product structured data. The 11.4.1 CSV exporter places
`MPN` after `GTIN, UPC, EAN, or ISBN`.

TanCommerce stores optional product-level and variation-level MPN text in the
native CMS collections. Published catalog reads expose the value on
`CatalogProduct` or `CatalogVariant`, including the variant objects in grouped
child output. Each value is independent. A variation with no own MPN does not
inherit the parent product's MPN, matching WooCommerce's documented variation
behavior.

The supported simple-product CSV path imports and exports the product-level
MPN while preserving exact text, including leading zeros. Variable-product and
variation CSV creation remains unsupported. [Bounded MPN CSV updates](./m02-mpn-csv-updates.md) support existing variation SKUs, and [variable CSV export](./m16-variable-csv-export.md) emits variation MPNs.

The [mapped variable catalog migration](./m16-variable-catalog-migration.md)
also preserves variation MPN text from supported WooCommerce REST manifests
and checks it during target reconciliation. This path does not import or export
WooCommerce variation CSV rows. Separate [MPN CSV updates](./m02-mpn-csv-updates.md) support existing records.

## Outcome and ownership

Merchants can edit product and variation MPN values through the existing
TanStack CMS collection editors. Hosts can read the product and variation
values through the public catalog API. Product-level MPN is included in the
supported simple-product CSV export and preview-and-import flow. TanCommerce
owns the commerce fields and public catalog shape, plus the existing
simple-product CSV mapping.
TanStack CMS supplies the field editor, publication-aware
collection reads, authorization, document validation, and atomic writes. The
starter needs no bespoke MPN screen. Storefront hosts own whether and how they
place MPN in their own structured data.

This uses TanCommerce's native product document field. It does not copy
WooCommerce's WordPress `_mpn` metadata key or add a parallel metadata path.

## Acceptance scenarios

| Scenario                                                       | Independently observable completion criterion                                                                                        |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Staff opens a product in the CMS editor                        | The `Manufacturer part number (MPN)` text field is present through the product collection definition and uses the native CMS editor. |
| A published product has MPN `0000123400`                       | Public CMS collection reads return that exact string, including leading zeros.                                                       |
| A published product variant has MPN `0000567800`               | Public CMS variant reads and the parent product's `CatalogVariant` return that exact string, including leading zeros.                |
| A parent product has an MPN and its variation does not         | The catalog returns the parent MPN and omits `mpn` from the variation. It does not inherit the parent value.                         |
| A grouped child and its variant have separate MPN values       | The grouped catalog child and nested `CatalogVariant` expose their respective values.                                                |
| Staff exports a supported simple product with MPN `0000123400` | The CSV `MPN` column follows GTIN and emits `0000123400` without numeric conversion.                                                 |
| Staff imports a new simple product with MPN `0000123400`       | The product document stores the exact string.                                                                                        |
| An update CSV omits `MPN`                                      | Existing product MPN remains unchanged.                                                                                              |
| An update CSV includes an empty MPN cell                       | Existing product MPN is cleared to an empty string.                                                                                  |
| An MPN cell begins with a spreadsheet formula marker           | Import is rejected before catalog writes. Export fails closed instead of emitting a formula-bearing CSV.                             |
| Anonymous or viewer session attempts CSV import/export         | The existing staff-only operation authorization rejects the request.                                                                 |

The storage and CSV acceptance scenarios are tested in
`packages/core/tests/product-csv-import.test.ts`,
`packages/core/tests/product-csv.test.ts`, and
`packages/core/tests/product-csv-ops.test.ts`. Product and variant catalog
projections are tested in `packages/core/tests/catalog-browse.test.ts` and
`packages/core/tests/grouped-catalog.test.ts`.

## Evidence state

| Stage                  | State                                                                         | Evidence                                                                                                                                                                                                                                                                                                                                                                              |
| ---------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Specified              | Complete for product and variation fields, with simple-product CSV support    | This document and the versioned WooCommerce sources below.                                                                                                                                                                                                                                                                                                                            |
| Implemented            | Product and variation fields are merged; simple-product CSV mapping is merged | Product field, catalog projection, and simple-product CSV support merged in PR #310. Variation collection field and `CatalogVariant` projection merged in PR #311. Full variable-product CSV creation remains unsupported. Bounded export and existing-record MPN updates are available in later work.                                                                                |
| Locally verified       | Product and variation field behavior passed focused and workspace checks      | Variation-focused `catalog-browse` and `grouped-catalog` tests passed (13 tests). `pnpm run test` passed all 6 workspace tasks: core 1,083 passed / 24 skipped, create 14 passed, Flutterwave 60 passed, min-max quantity 56 passed, starter 341 passed / 1 skipped, Paystack has no test files. Build, full `vp check`, hygiene, docs links, publint, and declaration checks passed. |
| Provider/host verified | No independent host verification established                                  | Local CMS/PGlite verifies the repository's configured CMS host. No independently deployed consumer host was exercised.                                                                                                                                                                                                                                                                |
| Merged                 | Product and variation fields, plus simple-product CSV mapping, merged         | PR [#310](https://github.com/TanCommerce/tancommerce/pull/310) merged on 2026-12-23 at 15:06:57 UTC as `7c0118d391ec50b470dc0320e2db5e456000c3fe`. PR [#311](https://github.com/TanCommerce/tancommerce/pull/311) merged on 2026-12-23 at 15:48:06 UTC as `63215b4311e7c0796aa012d57846f16b0f0f0bd8`.                                                                                 |
| Released               | Not established                                                               | No package publication or installed-artifact check has occurred.                                                                                                                                                                                                                                                                                                                      |

## Known gaps

- WooCommerce 11.4.1 supports MPN on products and variations. TanCommerce
  stores and exposes both native values, but does not support variable-product
  creation through CSV. [Bounded MPN updates](./m02-mpn-csv-updates.md) and [variable export](./m16-variable-csv-export.md) cover existing records and export.
- The MPN increment does not address other WooCommerce 11.4 additions, such as
  expanded MCP abilities, UCP shopping readiness, product-collection filters,
  checkout-block styling and payment-selection behavior, social previews,
  checkout-draft webhook changes, or the CSV sale-date and relationship-import
  changes. Each remains subject to a separate parity and ownership review.
- The CMS collection exposes the product field to hosts. TanCommerce does not
  supply a WooCommerce-shaped REST route or generate product JSON-LD for every
  host storefront.
- No executable WooCommerce 11.4.1 instance was run. The comparison is against
  official documentation and tagged source plus TanCommerce local tests.
- This increment covers one WooCommerce 11.4 CSV capability. It does not roll
  every older parity row to 11.4.1 or close M02, M08 core parity, or overall
  WooCommerce parity.

## References

- [WooCommerce current release list](https://developer.woocommerce.com/releases/)
- [WooCommerce 11.4 release notes](https://developer.woocommerce.com/2026/12/17/woocommerce-11-4-release-notes/)
- [WooCommerce 11.4.1 release notes](https://developer.woocommerce.com/2026/12/17/woocommerce-11-4-1/)
- [WooCommerce product CSV documentation](https://woocommerce.com/document/product-csv-importer-exporter/)
- [WooCommerce 11.4.1 product CSV exporter](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/includes/export/class-wc-product-csv-exporter.php)
- [WooCommerce 11.4.1 product CSV import controller](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/includes/admin/importers/class-wc-product-csv-importer-controller.php)
- [WooCommerce 11.4.1 product CSV importer](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/includes/import/class-wc-product-csv-importer.php)
- [WooCommerce MPN support advisory](https://developer.woocommerce.com/2026/12/01/mpn-in-woocommerce-11-4/)
- [WooCommerce variable product documentation](https://woocommerce.com/document/variable-product/)
- [TanStack CMS operations registry at the pinned revision](https://github.com/TanStack/cms/blob/41e86d5baadbfb75f15354a5ce45a790b9bb54e6/docs/mcp/operations-registry.md)
- [TanStack CMS collection access guidance at the pinned revision](https://github.com/TanStack/cms/blob/41e86d5baadbfb75f15354a5ce45a790b9bb54e6/docs/architecture/authentication.md)
