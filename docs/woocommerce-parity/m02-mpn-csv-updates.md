# Product and variation MPN CSV updates

The [WooCommerce 11.4 MPN advisory](https://developer.woocommerce.com/2026/12/01/mpn-in-woocommerce-11-4/) and [product CSV importer guide](https://woocommerce.com/document/product-csv-importer-exporter/) describe MPNs and SKU-based updates. The comparison target is WooCommerce 11.4.1, reviewed on 2026-12-29.

The starter's product CSV screen offers a separate MPN update action. It accepts CSV containing SKU and MPN columns, including exported variation rows. Only those columns are applied. Preview shows each changed SKU and its old and new values. A blank MPN clears the field. The apply operation requires the preview token and rejects changed document revisions or ambiguous SKU matches.

| Scenario                                                                | Local acceptance evidence                                                         |
| ----------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Update a product and a variation with leading zeros                     | The CMS integration test checks exact stored text and preserves unrelated fields. |
| Change a document after preview                                         | The apply request returns a conflict and requires a new preview.                  |
| Clear an MPN                                                            | An explicit empty cell clears only the matched record.                            |
| Submit an unknown, duplicate, unpublished or formula-bearing SKU or MPN | Validation rejects the request before writes.                                     |
| Use a viewer session                                                    | The operation denies access.                                                      |
| Apply from the starter                                                  | The UI test checks per-SKU preview and explicit confirmation.                     |

The operation requires writable atomic storage and collection locks. It accepts up to 500 rows, 500 columns and 1 MiB, with a scan limit of 5,000 documents per collection. It updates existing published records only. Other columns are ignored, and this action creates no products or variations. The [mapped migration](./m16-variable-csv-export.md) and [variable catalog migration](./m16-variable-catalog-migration.md) cover separate bounded workflows.

Evidence is local to the CMS integration and starter tests. Full WooCommerce CSV import, independent host verification and released-consumer verification remain open.
