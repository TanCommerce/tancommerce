# M16 historical refunded orders

The bounded WooCommerce 11.4.1 planner supports one amount-only refund on an
unadjusted, fully captured historical order. It requires the original capture
observation and a separate successful refund observation. It never contacts a
provider or authorizes cutover.

```sh
node scripts/woocommerce-parity/migration-historical-refunded-orders.mjs /protected/manifest.json
```

Start with the [paid order manifest](./m16-historical-paid-orders.md). Include
each order's single refund reference, the Woo refund in `source.refunds` as
`{orderId, data}`, and a `refundObservations` entry with `sourceOrderId`,
`sourceRefundId`, `provider`, `reference`, `evidenceRef`, `refundedAt`,
`observedAt`, `amount`, `currency` and `status: "succeeded"`. The refund data
must have its amount, UTC creation date and an empty `line_items` array.
Reasons and metadata must be empty. Protect the inputs and outputs as private
merchant data.

Configure `orderAdministration.authorizePaidRefundMigration`. The host must
independently verify the source order and refund, original capture, provider
account and environment, successful refund reference, amount and timestamp,
and uniqueness against existing live and historical records. Recheck the grant
in the supplied transaction. Submit the reviewed request to
`tancommerceImportHistoricalPaidOrders` as staff. Preview is the default.
Set `apply: true` only after review.

The importer records a historical ledger entry and blocks fulfillment. It does
not issue a refund, create a checkout attempt or restore stock. Changed targets
and duplicate refund references block retries. The entry is identified as
`historical` in authorized staff refund history.

Compare the authorized migration evidence with the manifest using
`reconcile-historical-payments.mjs`. Compare the staff order detail with the
Woo refund snapshot using the [refund reconciliation guide](./m16-refund-reconciliation.md).
Both comparisons require independently reviewed mappings and return no cutover
authorization.

Multiple refunds, itemized refunds, reasons, adjusted orders, restocking and
unverified provider outcomes require separate mapping and verification.
