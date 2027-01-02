# M02 row evidence against WooCommerce 11.4.2

Checked 2027-01-02 against the tagged WooCommerce 11.4.2 source and the
repository's current tests. This record gives row-specific evidence for
CAT-025, CAT-026, CAT-027, CAT-029 and INT-09. It does not close M02 or assert
core parity. The starter's local CMS/PGlite tests are repository-host evidence
only. No independently deployed host or released consumer was tested.

## Per-row results

| Row                               | Current local evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Remaining gaps and parity limit                                                                                                                                                                                                                                                          |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CAT-025 shopper lists             | `packages/core/tests/shopper-product-lists.test.ts` exercises account-owned list creation, editing, deletion, product visibility, guest rejection and owner isolation. Starter tests `guest-product-lists.test.tsx`, `saved-product-batch.test.tsx` and `saved-cart-items.test.tsx` cover guest-list handling, saved-item actions and the separate cart transition. The implementation is opt-in and keeps saved lists separate from cart pricing and inventory reservations. | Lists are account-scoped. WooCommerce's broader experimental guest-list and sharing behavior is not established. Multiple wildcard-variant choices, independent host identity/storage verification and a released-consumer check remain open.                                            |
| CAT-026 product and variation MPN | Core CSV/import tests, `product-mpn-csv.test.ts`, catalog tests and the starter MPN screen tests preserve MPN as text, including leading zeroes, on products and variations. The focused core run passed 43 tests across six files.                                                                                                                                                                                                                                           | TanCommerce's standard product CSV path does not create variable products and variation rows. Existing-record MPN updates and mapped migration/export are bounded paths. Independent host and released-artifact evidence is absent.                                                      |
| CAT-027 collection filters        | `packages/starter/tests/catalog-collection-filters.test.tsx` verifies editing one collection's facets without losing another collection or unknown selections. `catalog-collection-state.test.ts` verifies independent collection URL round-trips, encoded values and forwarding of attribute selections. The focused starter run passed both files.                                                                                                                          | Dynamic facet counts, variation-specific matching, broader WooCommerce query combinations and independent host behavior remain unverified. Passing local state tests is not full Product Collection parity.                                                                              |
| CAT-029 share previews            | `catalog-social-preview.test.ts` verifies public shop/search metadata, validated public filters, safe canonical URLs and omission of unknown taxonomy names and unsafe origins. `product-social-preview.test.ts` verifies product metadata, public-origin handling, unsafe image rejection, price availability and gallery limits. `catalog-taxonomy-page.test.ts` verifies public category paths and category Open Graph canonical metadata without query credentials.       | Full route behavior for every public page still needs an independent host check. Whether public search terms should be omitted from share URLs needs a privacy decision. Full WooCommerce structured-data combinations and released-consumer behavior remain open.                       |
| INT-09 product CSV                | Core product CSV, MPN, sale-window and ops tests cover bounded product import/export, exact string preservation, formula rejection, malformed rows, staff authorization and retry-safe preview/apply behavior. The existing docs describe covered product types and unsupported shapes.                                                                                                                                                                                       | Current import is intentionally all-or-nothing and narrower than WooCommerce. Variable-product and variation creation, broader relationship targets, image/download mapping, extension metadata, full warning parity, independent host storage and installed-release checks remain open. |

The focused commands run from each package directory on 2027-01-02 were:

```sh
# packages/core
vp test --maxWorkers=2 tests/shopper-product-lists.test.ts tests/product-mpn-csv.test.ts tests/product-csv-import.test.ts tests/product-csv-ops.test.ts tests/product-csv.test.ts tests/product-csv-sale-window.test.ts
# 6 files passed, 43 tests passed, no type errors

# packages/starter
vp test --maxWorkers=2 tests/catalog-collection-filters.test.tsx tests/catalog-collection-state.test.ts tests/catalog-social-preview.test.ts tests/product-social-preview.test.ts
# 4 files passed, 22 tests passed

vp test --maxWorkers=2 tests/guest-product-lists.test.tsx tests/saved-product-batch.test.tsx tests/saved-cart-items.test.tsx
# 3 files passed, 9 tests passed

vp test --maxWorkers=2 tests/catalog-taxonomy-page.test.ts
# 1 file passed, 2 tests passed
```

## Tagged reference

- [WooCommerce 11.4.2 shopper list item](https://github.com/woocommerce/woocommerce/blob/11.4.2/plugins/woocommerce/src/Internal/ShopperLists/ShopperListItem.php)
- [WooCommerce shopper lists guidance](https://developer.woocommerce.com/2026/06/26/shopper-lists/)
- [WooCommerce 11.4 release notes](https://developer.woocommerce.com/2026/12/17/woocommerce-11-4-release-notes/)
- [WooCommerce MPN advisory](https://developer.woocommerce.com/2026/12/01/mpn-in-woocommerce-11-4/)
- [WooCommerce 11.4.2 product model](https://github.com/woocommerce/woocommerce/blob/11.4.2/plugins/woocommerce/includes/abstracts/abstract-wc-product.php)
- [WooCommerce 11.4.2 CSV importer](https://github.com/woocommerce/woocommerce/blob/11.4.2/plugins/woocommerce/includes/import/class-wc-product-csv-importer.php)
- [WooCommerce 11.4.2 CSV exporter](https://github.com/woocommerce/woocommerce/blob/11.4.2/plugins/woocommerce/includes/export/class-wc-product-csv-exporter.php)
- [WooCommerce social preview advisory](https://developer.woocommerce.com/2026/12/01/woocommerce-11-4-pre-release/#better-previews-for-shared-store-links)
- [WooCommerce 11.4.2 product Open Graph source](https://github.com/woocommerce/woocommerce/blob/11.4.2/plugins/woocommerce/src/Internal/StructuredData/ProductOpenGraphTags.php)
- [WooCommerce 11.4.2 taxonomy Open Graph source](https://github.com/woocommerce/woocommerce/blob/11.4.2/plugins/woocommerce/src/Internal/StructuredData/ProductTaxonomyOpenGraphTags.php)
