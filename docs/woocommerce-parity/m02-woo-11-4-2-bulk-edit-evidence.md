# M02 / 11.4.2 product bulk-edit evidence

## Reference behavior

WooCommerce 11.4.2's product-list bulk editor supports category and brand assignment changes across selected products. Its tagged E2E test verifies adding an unassigned term, removing a shared term, and preserving mixed assignments when unchanged. The 11.4.2 client change tracks the affected taxonomy scope in the request so a large product selection does not depend on repeatedly sending product-term details.

- [WooCommerce 11.4.2 quick-edit source](https://github.com/woocommerce/woocommerce/blob/11.4.2/plugins/woocommerce/client/legacy/js/admin/quick-edit.js)
- [WooCommerce 11.4.2 bulk taxonomy E2E test](https://github.com/woocommerce/woocommerce/blob/11.4.2/plugins/woocommerce/tests/e2e/tests/product/product-bulk-edit-taxonomies.spec.ts)

## TanCommerce and TanStack CMS boundaries

TanStack CMS's pinned content list provides bulk publish, unpublish, delete, restore, and purge. Those are generic document lifecycle operations. It does not provide product-field or taxonomy bulk editing, so TanCommerce should not label CMS lifecycle actions as product bulk-edit parity.

TanCommerce's product CSV importer provides a different catalog batch workflow. It previews rows, caps import input at 5,000 records, supports revision-checked updates of eligible simple products by SKU, and writes categories and tags through one required atomic CMS storage transaction. A validation error in any row results in zero imported or updated products. The starter requires preview and explicit import confirmation.

TanCommerce now also provides the `tancommerceBulkEditProductTaxonomies` operation. It previews selected product IDs, then applies category and brand add/remove deltas under one required atomic CMS transaction. The operation preserves each product's untouched and mixed assignments, checks collection access and published added terms, and requires the preview token to match current product revisions. The starter Product CSV admin route now uses TanStack CMS list operations to load products and taxonomy terms, retains selection across cursor pages, and presents a preview plus explicit apply confirmation. This is a focused starter workflow rather than an extension of the native content-list table.

## Local evidence

- `packages/core/tests/product-csv-import.test.ts` verifies the 5,000-row limit and rejects oversized input.
- `packages/core/tests/product-csv-ops.test.ts` verifies SKU-only update matching and that an invalid later row prevents earlier valid rows and newly resolved categories from being written.
- `packages/core/tests/product-taxonomy-bulk-edit.test.ts` verifies preview/apply, mixed assignment preservation, draft-state preservation, stale-preview rejection, missing and duplicate product rejection, unpublished-term rejection, unauthorized access, and rejection of read-only, batch, and composite storage before writes. `packages/starter/tests/admin-product-taxonomy-bulk-edit.test.tsx` verifies native CMS list paging, selection retention across pages, and preview confirmation before apply.
- `docs/woocommerce-parity/m02-product-csv-import.md` records the starter preview flow, permissions, supported fields, and transaction contract.
- The CMS UI's pinned `ui-react/README.md` describes content-list bulk lifecycle actions. `ui-react/src/components/content-list.tsx` applies collection-scoped authorization to those actions.

These tests establish validation atomicity for the CSV batch contract. They do not simulate a storage adapter failing after one successful document write, nor do they cover arbitrary host limits for a 5,000-row transaction. Those runtime failure and host-capacity cases remain release-gate evidence.

## Evidence status and remaining gap

| Stage                  | State                                                                                                                                                                                                                                                                 |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Specified              | WooCommerce mixed-state taxonomy bulk editing, CMS lifecycle bulk actions, and TanCommerce CSV batch semantics are distinguished here.                                                                                                                                |
| Implemented            | TanStack CMS supplies generic lifecycle bulk actions. TanCommerce supplies a reviewed CSV update flow and a preview/apply core operation for category and brand deltas. The starter has a focused selection and confirmation workflow on the Product CSV admin route. |
| Locally verified       | CSV row limits and validation plus taxonomy preview/apply, mixed-state preservation, list pagination, permissions, stale revisions, and invalid terms are covered by the cited tests. Transactional failure after a prior document write is not injected.             |
| Provider/host verified | Not established for a representative large catalog or host storage adapter.                                                                                                                                                                                           |
| Merged                 | Included on `origin/main` at `aba8f02b2cab3a6cc13575d5b8f23c9da5d5ba51` (PR #781).                                                                                                                                                                                    |
| Released               | No released artifact evidence is claimed.                                                                                                                                                                                                                             |

D1142-03 remains open for comparison against WooCommerce's exact selected-row UX, host-scale transaction verification, and WooCommerce REST compatibility. The operation uses CMS authorization and storage transactions rather than reproducing WordPress list-table or taxonomy internals.
