# M16 historical exclusive fee taxes

The WooCommerce 11.4.1 planner supports positive taxable fee lines with
exclusive, non-compound tax when product, shipping and coupon tax are zero.
The [order REST schema](https://woocommerce.github.io/woocommerce-rest-api-docs/#order-properties)
and [tagged fee item](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/includes/class-wc-order-item-fee.php)
define fee totals and tax allocations.

Supply explicit `taxRates`, `taxClasses` for product variants, and
`feeTaxClasses` mapping source class names to target classes in the protected
manifest. Each fee's rate amounts must reconcile with the order tax lines and
total. The planner rejects compound taxes, unmapped classes and rates, metadata,
and other adjustments.

```sh
node scripts/woocommerce-parity/migration-historical-taxed-fee-orders.mjs /protected/manifest.json
node scripts/woocommerce-parity/migration-historical-paid-orders.mjs /protected/manifest.json
```

Pending orders use `tancommerceImportHistoricalTaxedFeeOrders` with
`authorizeTaxedFeesMigration`. Captured orders use
`tancommerceImportHistoricalPaidOrders` with `authorizePaidTaxedFeesMigration`.
The host must independently verify the source order, account, items, fee classes,
rate allocations and any capture in the transaction. Other grants cannot
authorize taxed fees.

The stored snapshot retains the fee taxes and product classes for tax reporting.
Verify the [financial comparison](./m16-order-financial-reconciliation.md) and
[historical payment observations](./m16-order-payment-reconciliation.md) before
cutover. Imports do not move money, reserve stock or authorize fulfillment.
Mixed product or shipping tax, coupons, refunds, compound taxes and production
cutover remain open. Keep manifests and outputs private.
