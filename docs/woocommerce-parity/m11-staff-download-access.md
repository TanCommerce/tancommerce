# Merchant download access

The [WooCommerce downloadable product guide](https://woocommerce.com/document/digital-downloadable-product-handling/) describes merchant control of downloadable product delivery. The [order editor guide](https://woocommerce.com/document/managing-orders/view-edit-or-add-an-order/) describes regenerating download permissions on an order. Both were reviewed on 2026-12-26 against the WooCommerce 11.4.1 core target.

TanCommerce staff can revoke or restore an existing order-linked grant in the order screen. The host authorizes the order in the same transaction. Changes require an authenticated CMS staff session with publish permission. The grant must belong to the order's stored download snapshot and the checkout must belong to the configured store. The UI never receives private asset identifiers.

| Scenario                                                        | Evidence                                                                                    |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Revoke and restore a paid order's grant                         | Core integration test checks shopper denial, restored access and unchanged count and limit. |
| Submit a stale revision or attempt restoration after exhaustion | Core integration test expects a conflict.                                                   |
| Use a viewer session or access another store's order            | Core integration test expects denial.                                                       |

WooCommerce regeneration can grant fresh permissions. This slice does not create new grants, reset limits, extend expiry or restore access for refunded or cancelled orders. A released host must verify the staff screen and private media delivery separately. Full digital product parity remains open.
