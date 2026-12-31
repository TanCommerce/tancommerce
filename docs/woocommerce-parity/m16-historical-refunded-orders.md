# M16 historical refunded orders

For captured orders combining untaxed shipping with a coupon or line tax, see
[historical shipping adjustments](./m16-historical-shipping-adjustments.md).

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

For a batch containing different supported adjustment shapes, preview each
group with

```sh
node scripts/woocommerce-parity/migration-historical-refund-groups.mjs /protected/manifest.json
```

The manifest uses the same fields and supports up to 100 refunded orders.
The planner groups unadjusted, untaxed shipping, and exclusive tax or coupon
orders. It checks payment and refund identity uniqueness across the batch.
Each returned request has `apply: false`. Review each group and use the
corresponding host authorization grant before submitting it to the staff
operation. Shipping combined with tax or coupons remains unsupported.

For a combined comparison, run

```sh
node scripts/woocommerce-parity/reconcile-historical-refunds.mjs /protected/comparison.json
```

Supply `manifest`, `mappings` in the refund guide's order-mapping format,
and `targets` with `orders` and `migrationEvidence` arrays containing the
complete authorized staff operation results. The comparison checks both reads
against the planned line items, capture, refund and ledger timestamp.
Exit 0 indicates a match, 1 a mismatch and 2 invalid input. It cannot
authenticate the files or independently verify provider records.

Multiple refunds, itemized refunds, reasons, adjusted orders, restocking and
unverified provider outcomes require separate mapping and verification.
