# M06 partial fulfillment records

The staff operation `tancommerceRecordAdminOrderFulfillment` records a
confirmed single-store fulfillment against saved order quantities. The CMS
publish permission and a host order grant are required. The operation
rechecks the grant and checkout payment and stock snapshots in the transaction.
Each request has a UUID and records the authenticated actor, quantities and
optional HTTPS tracking details. Repeating the same request is safe. Reusing
its identity for different data is rejected.

| Scenario                                                                              | Expected outcome                                                       |
| ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Record one of two available units                                                     | The order remains processing and the staff detail includes the record. |
| Record the remaining unit                                                             | The order becomes fulfilled.                                           |
| Retry an identical request                                                            | The existing record is returned without another write.                 |
| Request excess units, use a foreign variant or race another request                   | At most the available quantity is recorded.                            |
| Use a denied grant, lack publish permission, or target an unpaid or marketplace order | No record is written.                                                  |
| Submit an HTTP tracking URL                                                           | Validation rejects the request.                                        |

The existing complete-order operation remains available before any partial
record exists. After a partial record, the remaining quantities must be
recorded through the new operation. Backordered units cannot be fulfilled
through this workflow until a supported availability confirmation exists.
This operation does not book carriers, send customer messages, support
fulfillment edits or cancellations, or establish independent host or release
verification. The starter provides a single-variant form with same-tab request recovery.

The [WooCommerce 11.4.1 source](https://github.com/woocommerce/woocommerce/tree/11.4.1/plugins/woocommerce/src/Admin/Features/Fulfillments)
provides the fulfillment lifecycle comparison. The implementation uses CMS
operations and private order data. Local CMS storage tests are in
`packages/core/tests/order-fulfillment.test.ts`.
