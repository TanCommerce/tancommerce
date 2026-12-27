# POS cash refund recording

The [WooCommerce POS order history guide](https://woocommerce.com/document/woo-mobile-app-point-of-sale-mode/#pos-order-history)
is the inherited 11.3.2 reference for POS-06 in the 11.4.1 inventory.

The existing `tancommerceRecordManualOrderRefund` operation can record an
externally completed cash refund for a verified POS sale. Its host authorization
callback receives the distinct `record_pos_cash` action. Hosts must explicitly
authorize that action for the order's store and location and verify the staff
member's grant using the supplied transaction. Existing hosts should review
their authorization logic before enabling this action.

The operation checks the original cash receipt and consumed checkout, bounds
the refund by the remaining paid amount and uses the existing refund ledger.
Matching retries return the recorded result. Optional item restocking uses the
shared refund allocation and inventory workflow. The operation records an
already completed cash handoff and requires a unique external reference.
It does not dispense cash or verify a physical handoff.

Run `vp test --maxWorkers=2 packages/core/tests/pos-cash-refund.test.ts`.
Local tests cover authorization, partial and full refunds, excessive amounts,
changed retries, receipt status and one-time selected-item restocking.

Card-reader refunds, provider reconciliation, device verification and
released-host evidence remain open. Cash refund recording requires a host
authorization policy and a staff workflow for the actual cash handoff.
