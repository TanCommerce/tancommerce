# M02 product MPN and CSV increment

## Reference and scope

The comparison reference is WooCommerce 11.4.1, released 2026-12-17. Official
documentation and tagged source were checked on 2026-12-23. WooCommerce 11.4
adds a product and variation MPN property, maps the `MPN` product CSV column,
and includes MPN in product structured data. The 11.4.1 CSV exporter places
`MPN` after `GTIN, UPC, EAN, or ISBN`.

This increment adds an optional product-level MPN to the TanCommerce product
collection and the supported simple-product CSV path. It preserves the exact
string, including leading zeros. The existing importer remains limited to
simple products matched by SKU. No variable-product or variation CSV support is
added.

## Outcome and ownership

Merchants can edit a product's MPN through the existing TanStack CMS collection
editor, include it in the existing simple-product CSV export, and import or
update it through the existing preview-and-import flow. Published product CMS
reads and the `readCatalog()` API include configured MPN for host catalog use.
TanCommerce owns the commerce field, public catalog shape, and CSV mapping.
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
| Staff exports a supported simple product with MPN `0000123400` | The CSV `MPN` column follows GTIN and emits `0000123400` without numeric conversion.                                                 |
| Staff imports a new simple product with MPN `0000123400`       | The product document stores the exact string.                                                                                        |
| An update CSV omits `MPN`                                      | Existing product MPN remains unchanged.                                                                                              |
| An update CSV includes an empty MPN cell                       | Existing product MPN is cleared to an empty string.                                                                                  |
| An MPN cell begins with a spreadsheet formula marker           | Import is rejected before catalog writes. Export fails closed instead of emitting a formula-bearing CSV.                             |
| Anonymous or viewer session attempts CSV import/export         | The existing staff-only operation authorization rejects the request.                                                                 |

The storage and CSV acceptance scenarios are tested in
`packages/core/tests/product-csv-import.test.ts`,
`packages/core/tests/product-csv.test.ts`,
`packages/core/tests/product-csv-ops.test.ts`, and
`packages/core/tests/catalog-browse.test.ts`.

## Evidence state

| Stage                  | State                                                                       | Evidence                                                                                                                                                                                                                                                                                    |
| ---------------------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Specified              | Complete for this field and simple-product CSV increment                    | This document and the versioned WooCommerce sources below.                                                                                                                                                                                                                                  |
| Implemented            | Implemented in the M02 MPN worktree                                         | Product collection field, CSV header and export mapping, import mapping, catalog and grouped-child projection, and tests. PR is pending.                                                                                                                                                    |
| Locally verified       | Package and workspace checks passed, with one recorded root check issue     | Five focused core test files passed, 33 tests passed. The full workspace suite passed, along with the build, package checks, hygiene, publint, and declaration checks. Root-wide `vp check` failed only in `docs-site` because `vite/client` cannot be resolved. Hosted checks are pending. |
| Provider/host verified | Not applicable to the field mapping and not established for a separate host | Local CMS/PGlite verifies the repository's configured CMS host. No independently deployed consumer host was exercised.                                                                                                                                                                      |
| Merged                 | Pending                                                                     | No merge has occurred for this increment.                                                                                                                                                                                                                                                   |
| Released               | Not established                                                             | No package publication or installed-artifact check has occurred.                                                                                                                                                                                                                            |

## Known gaps

- WooCommerce 11.4.1 supports MPN on products and variations. TanCommerce does
  not yet support variation-row CSV import/export, so variation MPN is not
  covered.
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
- [TanStack CMS operations registry at the pinned revision](https://github.com/TanStack/cms/blob/41e86d5baadbfb75f15354a5ce45a790b9bb54e6/docs/mcp/operations-registry.md)
- [TanStack CMS collection access guidance at the pinned revision](https://github.com/TanStack/cms/blob/41e86d5baadbfb75f15354a5ce45a790b9bb54e6/docs/architecture/authentication.md)
