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
and unsupported adjustments in the fee-only planner.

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
For orders with shipping, coupons or product tax, use the combined planner.

```sh
node scripts/woocommerce-parity/migration-historical-adjusted-taxed-fee-orders.mjs /protected/manifest.json
```

It separates fee tax from order rate totals and validates the remaining order
with the existing shipping, coupon and tax planners. Pending orders with
additional adjustments use `tancommerceImportHistoricalAdjustedTaxedFeeOrders`
and `authorizeAdjustedTaxedFeesMigration`. Captured orders require
`authorizePaidAdjustedTaxedFeesMigration`. These grants must verify every
adjustment and the capture together. A fee-only grant cannot authorize them.

Compound taxes, refunds combined with taxed fees, inclusive pricing and
production cutover remain open. Keep manifests and outputs private.
