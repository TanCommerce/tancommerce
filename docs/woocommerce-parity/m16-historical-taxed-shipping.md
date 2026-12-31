# M16 historical taxed shipping

The bounded WooCommerce 11.4.1 planner supports one shipping charge with
exclusive, non-compound tax, including product tax and one non-shipping coupon.
It reconciles the shipping line's tax by rate against the order tax lines and
the order's shipping and total tax. The remaining product allocations use the
existing [shipping adjustment planner](./m16-historical-shipping-adjustments.md).
The [tagged shipping item](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/includes/class-wc-order-item-shipping.php)
and [REST serializer](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/includes/rest-api/Controllers/Version2/class-wc-rest-orders-v2-controller.php#L261-L275)
define the shipping tax entries. The [order REST reference](https://woocommerce.github.io/woocommerce-rest-api-docs/#order-properties)
distinguishes product and shipping tax totals.

Supply the [tax mappings](./m16-historical-tax-orders.md), shipping fields and
`targetShippingTaxClass` in the protected manifest. Use the empty string for
the standard class. Verify the historical shipping class independently from
store records because the order shipping line does not establish it.

```sh
node scripts/woocommerce-parity/migration-historical-taxed-shipping-orders.mjs /protected/manifest.json
```

Unpaid orders use `tancommerceImportHistoricalShippingAdjustedOrders` with
`authorizeShippingAdjustedMigration`. Captured orders use the existing paid
planner and `authorizePaidShippingAdjustedMigration`. Amount-only refunds use
the [refund manifest](./m16-historical-refunded-orders.md) and the same paid
grant, which must independently verify the refund as well. The host must verify
shipping, class, rate allocations, coupon, ownership and payment evidence where
applicable in the transaction. Other grants do not authorize the combination.

Compare authorized migration evidence with `reconcile-historical-payments.mjs`
for captured orders and the [financial comparison](./m16-order-financial-reconciliation.md)
for unpaid orders. Imports do not move money, reserve inventory or authorize
fulfillment. Multiple shipping lines, compound or inclusive tax, itemized refunds
and multiple refunds remain unsupported. Cutover requires separate verification.
Protect manifests and outputs as private merchant data.
