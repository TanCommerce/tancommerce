# M06 voiding a local fulfillment record

Authorized staff can void a mistaken single-store fulfillment record.
The original record remains in the private order ledger with the actor,
timestamp and void request identity. A completed order returns to processing
and the voided quantities can be recorded again. The operation does not cancel
a carrier shipment or send a customer message.

| Scenario                                                     | Expected outcome                                               |
| ------------------------------------------------------------ | -------------------------------------------------------------- |
| Void a completed record                                      | The audit entry remains, and the order returns to processing.  |
| Retry the same void                                          | The saved result is returned without another change.           |
| Reuse a request identity for another action                  | The operation rejects the request.                             |
| Attempt a void without the staff grant or publish permission | The operation denies access and leaves the record unchanged.   |
| Lose the browser response                                    | The starter retries the same request identity in the same tab. |

The [11.4.1 fulfillment lifecycle](https://github.com/woocommerce/woocommerce/tree/11.4.1/plugins/woocommerce/src/Admin/Features/Fulfillments)
is the reference. The CMS tests and starter interaction tests cover the local
workflow. Marketplace records, refunded orders, carrier cancellation, customer
notifications and independent host verification remain outside this slice.

After building the workspace, run
`cd packages/starter && node scripts/verify-fulfillment-host.mjs` to exercise
the built package through the CMS HTTP handler. The isolated PGlite host
creates a zero-pay checkout, denies a shopper's staff operation, records two
fulfillments, retries one and voids the other. This is a local host fixture,
using a test authentication adapter. It does not establish an independent
host or registry release.
