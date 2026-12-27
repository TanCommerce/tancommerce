# POS order history and receipt data

The [WooCommerce mobile POS guide](https://woocommerce.com/document/woo-mobile-app-point-of-sale-mode/#pos-order-history)
and its [receipt section](https://woocommerce.com/document/woo-mobile-app-point-of-sale-mode/#print-receipt)
are the inherited 11.3.2 references for POS-05 and POS-06 in the 11.4.1 inventory.

Authorized staff can list cash sales for a location through
`tancommerceListPosOrders` and retrieve the saved receipt data using
`tancommerceGetPosOrderReceipt`. The host's POS location resolver must
authorize the current staff member on each request. The server filters by
store and location and verifies each order against its consumed checkout
attempt. Receipt data includes saved line prices, totals, cash received and
change. It excludes customer contact details, cashier identity and internal
request fingerprints. A client can render the data for a supported printer
without creating another sale.

History pagination uses an offset and can shift as new sales arrive. Refresh
the first page when current results are required. An inconsistent or missing
receipt fails closed.

Run `vp test --maxWorkers=2 packages/core/tests/pos-history.test.ts` to verify
staff and location denial, store isolation, pagination and saved receipt
values against local cash sales.

A cashier may capture an optional `receiptEmail` at cash completion after
obtaining the shopper's permission. The explicit
`tancommerceSendPosOrderReceipt` operation sends only to that saved address.
It uses the configured mail adapter and a stable idempotency key. Adapters must
honor the key to prevent duplicate delivery on retries. No automatic order
confirmation is sent for POS sales. Delivery errors do not change the sale.
A missing address or mail adapter fails explicitly.

The local test covers captured-address delivery, authorization, stable retry
keys and adapter failure. Physical printing and printer error handling remain
unverified. POS cash refunds and provider/card refund reconciliation require
separate implementation and host verification. The history is not a refund
authorization. Released-consumer evidence remains open.
