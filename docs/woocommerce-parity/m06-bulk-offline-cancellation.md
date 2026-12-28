# Bulk cancellation of unpaid offline orders

The offline payments screen accepts up to 25 distinct order IDs. Staff must
confirm that no funds were received and that none of the orders was fulfilled.
The `tancommerceBulkCancelUnpaidOfflineOrders` operation reauthorizes each ID
and invokes the existing single-order cancellation transaction independently.
The server checks the payment receipt, fulfillment and inventory state before
restoring allocated stock. Repeating a confirmed cancellation does not restore
stock twice.

Each result is `cancelled`, `not_found`, `ineligible` or `unconfirmed`.
Unauthorized and missing orders share the `not_found` result. Review an
unconfirmed result using the staff order screen before retrying. A batch can
partially succeed and does not cancel paid, fulfilled, cash-on-delivery or
marketplace orders. No refund or provider action is initiated.

Local tests cover input limits, authorization, mixed results, retries, receipt
conflicts and the starter confirmation screen. Independent host and released
artifact verification remain open. This covers one bulk action under ORD-013.
