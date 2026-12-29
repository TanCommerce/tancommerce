# Staff-requested order details email

The [WooCommerce single-order guide](https://woocommerce.com/document/managing-orders/view-edit-or-add-an-order/) describes sending order details to the customer. The comparison targets WooCommerce 11.4.1, reviewed on 2026-12-29.

Authorized staff can request a copy for a confirmed single-store online order. The recipient comes from the order. The request creates a private staff audit note and queues a durable CMS event in the same transaction. Repeating the request ID returns the existing queued result. The worker rechecks payment, order state, store identity and the recipient hash before sending.

| Scenario                                      | Local acceptance evidence                                                                |
| --------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Request a copy as authorized staff            | The CMS integration test dispatches one message to the stored address with order totals. |
| Repeat the same request                       | The operation returns the existing queued result and the worker receives one request.    |
| Use a viewer session or another store's order | The operation denies access.                                                             |
| Change the recipient before dispatch          | The delivery function refuses to send.                                                   |
| Lose the response                             | The starter retries with the same request ID after explicit confirmation.                |

The message includes quantities, unit prices and the order total. Product names are unavailable in the stored checkout lines. Unpaid orders, payment links, POS and marketplace orders remain outside this workflow. A configured host mail adapter is required. Provider-side duplicate suppression depends on the adapter honoring the stable idempotency key. Delivery and released-host verification remain open.
