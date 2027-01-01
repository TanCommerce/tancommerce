# M02 / 11.4.2 product bulk-edit evidence

## Reference behavior

WooCommerce 11.4.2's product-list bulk editor supports category and brand assignment changes across selected products. Its tagged E2E test verifies adding an unassigned term, removing a shared term, and preserving mixed assignments when unchanged. The 11.4.2 client change tracks the affected taxonomy scope in the request so a large product selection does not depend on repeatedly sending product-term details.

- [WooCommerce 11.4.2 quick-edit source](https://github.com/woocommerce/woocommerce/blob/11.4.2/plugins/woocommerce/client/legacy/js/admin/quick-edit.js)
- [WooCommerce 11.4.2 bulk taxonomy E2E test](https://github.com/woocommerce/woocommerce/blob/11.4.2/plugins/woocommerce/tests/e2e/tests/product/product-bulk-edit-taxonomies.spec.ts)

## TanCommerce and TanStack CMS boundaries

TanStack CMS's pinned content list provides bulk publish, unpublish, delete, restore, and purge. Those are generic document lifecycle operations. It does not provide product-field or taxonomy bulk editing, so TanCommerce should not label CMS lifecycle actions as product bulk-edit parity.

TanCommerce's product CSV importer provides a different catalog batch workflow. It previews rows, caps import input at 5,000 records, supports revision-checked updates of eligible simple products by SKU, and writes categories and tags through one required atomic CMS storage transaction. A validation error in any row results in zero imported or updated products. The starter requires preview and explicit import confirmation. This workflow can perform supported catalog updates in batches, but it does not offer WooCommerce's selected-row mixed-state category/brand controls, does not cover every product type, and does not establish the 11.4.2 large-selection UI request behavior.

## Local evidence

- `packages/core/tests/product-csv-import.test.ts` verifies the 5,000-row limit and rejects oversized input.
- `packages/core/tests/product-csv-ops.test.ts` verifies SKU-only update matching and that an invalid later row prevents earlier valid rows and newly resolved categories from being written.
- `docs/woocommerce-parity/m02-product-csv-import.md` records the starter preview flow, permissions, supported fields, and transaction contract.
- The CMS UI's pinned `ui-react/README.md` describes content-list bulk lifecycle actions. `ui-react/src/components/content-list.tsx` applies collection-scoped authorization to those actions.

These tests establish validation atomicity for the CSV batch contract. They do not simulate a storage adapter failing after one successful document write, nor do they cover arbitrary host limits for a 5,000-row transaction. Those runtime failure and host-capacity cases remain release-gate evidence.

## Evidence status and remaining gap

| Stage                  | State                                                                                                                                                                                        |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Specified              | WooCommerce mixed-state taxonomy bulk editing, CMS lifecycle bulk actions, and TanCommerce CSV batch semantics are distinguished here.                                                       |
| Implemented            | TanStack CMS supplies generic lifecycle bulk actions. TanCommerce supplies a reviewed CSV update flow for its supported subset. A direct TanCommerce product bulk-field operation is absent. |
| Locally verified       | CSV row limit, preview/import behavior, SKU matching, permissions, and all-or-nothing validation are covered by the cited tests.                                                             |
| Provider/host verified | Not established for a representative large catalog or host storage adapter.                                                                                                                  |
| Merged                 | This evidence remains on the parity work branch pending a coherent PR batch.                                                                                                                 |
| Released               | No released artifact evidence is claimed.                                                                                                                                                    |

D1142-03 remains open for WooCommerce's selected-product mixed taxonomy editing, direct bulk request behavior, and host-scale transaction verification. A product-specific bulk action should use CMS authorization and storage transactions rather than reproduce WordPress list-table or taxonomy internals.
