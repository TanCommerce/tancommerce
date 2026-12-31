# M16 historical untaxed fees

The WooCommerce 11.4.1 migration planner supports positive, non-taxable fee
lines on pending or fully captured orders, with an optional single untaxed shipping charge. The
[WooCommerce REST order schema](https://woocommerce.github.io/woocommerce-rest-api-docs/#order-properties)
defines fee IDs, names, tax status, totals and tax entries. The
[tagged fee item](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/includes/class-wc-order-item-fee.php)
defines the underlying fields.

```sh
node scripts/woocommerce-parity/migration-historical-fee-orders.mjs /protected/manifest.json
node scripts/woocommerce-parity/migration-historical-paid-orders.mjs /protected/manifest.json
```

Use the [historical paid manifest](./m16-historical-paid-orders.md) for captured
orders, including independent payment observations. For pending orders submit
the preview to `tancommerceImportHistoricalFeeOrders` with
`authorizeFeesMigration`. Captured orders use
`tancommerceImportHistoricalPaidOrders` with `authorizePaidFeesMigration`.
The host must verify the source, account, items and fee IDs, names and amounts
against independent records in the supplied transaction. The paid grant also
requires independent capture verification. When shipping is present, configure the separate
`authorizeShippingFeesMigration` or `authorizePaidShippingFeesMigration` grant
and verify the shipping method, instance and amount as well. Other migration
grants cannot authorize this combination.

The import preserves fee lines in the pricing snapshot, leaves fulfillment
blocked and does not create checkout attempts, reserve stock or move money.
Use the [financial comparison](./m16-order-financial-reconciliation.md) on
authorized migration evidence and [payment reconciliation](./m16-order-payment-reconciliation.md)
for captured orders. The financial comparison checks names and amounts,
including duplicate names, but does not independently verify source fee IDs.
Taxable, negative, annotated or zero-value fees, combinations with
coupons, tax or refunds, and production cutover remain unsupported. Protect
manifests and outputs as private merchant data.
