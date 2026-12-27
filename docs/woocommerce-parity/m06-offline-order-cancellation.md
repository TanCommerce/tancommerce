# M06 unpaid offline order cancellation

The comparison uses WooCommerce 11.4.1. The
[order status guide](https://woocommerce.com/document/managing-orders/order-statuses/)
and [stock behavior advisory](https://developer.woocommerce.com/2026/07/17/failed-order-stock-update/)
were checked on 2026-12-26.

Authorized staff can cancel an unfulfilled, on-hold bank-transfer or cheque
order after confirming that no funds were received. The operation locks the
order, receipt, checkout and affected variants, restores only allocated tracked
stock, and records the cancellation in the order and checkout. Retrying a
successful cancellation does not restore stock again. Receipt recording and
cancellation cannot both succeed for the same order.

The starter exposes the action on the offline payments page. Hosts must
authorize the `cancel_order` action and verify actual receipt and fulfillment
state before using it. A recorded payment, shipment, changed inventory
configuration or inconsistent checkout prevents cancellation.

Local tests cover authorization, explicit confirmation, concurrent retries,
paid-order rejection and partially allocated backorders. This slice excludes
cash on delivery, provider payments, fulfilled orders, refunds, and shopper
self-service cancellation. It does not establish external bank reconciliation
or production host verification.
