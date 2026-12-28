# M16 historical shipping refunds

This bounded WooCommerce 11.4.1 migration supports one amount-only refund on a
fully captured order with one untaxed shipping charge. The amount is a refund of
the order as a whole. It does not allocate the refund to shipping or items.

```sh
node scripts/woocommerce-parity/migration-historical-shipping-refunded-orders.mjs /protected/manifest.json
```

Use the [historical refund manifest](./m16-historical-refunded-orders.md) with
the [shipping fields](./m16-historical-shipping-orders.md) and the original
capture amount including shipping. Refund observations must independently match
the source refund and provider. The planner rejects taxed shipping, coupons,
tax, itemized refunds, reasons and multiple refunds.

Configure `orderAdministration.authorizePaidShippingRefundMigration`. The host
must verify the original capture, shipping method and amount, refund reference,
amount, timestamp, provider account and environment, catalog and any account
binding in the supplied transaction. Other migration grants do not authorize
this combination. Submit the preview to `tancommerceImportHistoricalPaidOrders`
as authorized staff and apply only after review.

The importer records historical evidence and blocks fulfillment. It does not
move money, create a checkout attempt or restore inventory. Reconcile the
authorized migration evidence with `reconcile-historical-payments.mjs` and the
staff refund history with `reconcile-refunds.mjs`. Neither authorizes cutover.
Protect all manifests and outputs as private merchant data.
