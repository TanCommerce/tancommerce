# Order download permission regeneration

The [WooCommerce order editor](https://woocommerce.com/document/managing-orders/view-edit-or-add-an-order/), [order management guide](https://woocommerce.com/document/managing-orders/overview-and-bulk-management/), and [download guide](https://woocommerce.com/document/digital-downloadable-product-handling/) describe merchant regeneration of download permissions. The comparison targets WooCommerce 11.4.1, reviewed on 2026-12-29.

TanCommerce provides a confirmed order action and a confirmed bulk action for up to 25 orders on the current page. The CMS staff session must have publish permission. The host authorizes each order independently inside the storage transaction. Product and variant files come from the server, with private asset identifiers withheld from the UI.

| Scenario                              | Local acceptance evidence                                                                                                         |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Add and remove product files          | The integration test checks new grants, retirement of removed grants, and denial of removed downloads.                            |
| Regenerate a used or revoked grant    | The test checks that counts, expiry and revocation survive, while the current limit applies.                                      |
| Repeat the action                     | The test checks that no duplicate grants are created.                                                                             |
| Rename a file under the same asset ID | The operation rejects the change and preserves the prior permissions. Use a new asset ID for a different file.                    |
| Submit mixed bulk targets             | The integration test checks independent ineligible and not-found results, duplicate and size validation, and staff authorization. |
| Select orders in the starter          | The UI test checks confirmation, per-order results and an unconfirmed network failure.                                            |

This bounded implementation excludes marketplace and POS orders, orders with refunds or refund history, unavailable products and variants, and orders with more than 100 historical grants or current files. Existing usage and expiry are retained even when product settings change. Revoked grants stay revoked until explicitly restored through the separate access control. A storage adapter without collection locking cannot regenerate permissions. These restrictions and the absence of released host verification prevent a full parity claim.

The focused evidence is in `packages/core/tests/admin-download-access.test.ts` and `packages/starter/tests/admin-bulk-download-regeneration.test.tsx`. Private media delivery and a released host still require separate verification.
