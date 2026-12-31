# M16 historical refunds with tax or coupons

The WooCommerce 11.4.1 planner supports one independently verified amount-only
refund on a captured order with exclusive line tax, one non-shipping coupon, or
both. It uses the existing tax and coupon allocation checks. The refund is an
order amount and has no item, tax or coupon allocation.

```sh
node scripts/woocommerce-parity/migration-historical-adjusted-refunded-orders.mjs /protected/manifest.json
```

Combine the [historical refund manifest](./m16-historical-refunded-orders.md)
with the [tax](./m16-historical-tax-orders.md) and/or
[coupon](./m16-historical-discount-orders.md) mappings. The
[combined tax and coupon](./m16-historical-discount-tax-orders.md) rules also
apply. Shipping, fees, inclusive or compound tax, itemized refunds and multiple
refunds remain unsupported by this planner. See
[shipping adjustments](./m16-historical-shipping-adjustments.md) for the
separately authorized untaxed shipping combination.

Configure `orderAdministration.authorizePaidAdjustedRefundMigration`. The host
must independently verify the source, catalog, account binding, capture,
provider account and environment, refund outcome, coupon rule and tax rates
and allocations in the supplied transaction. Other grants do not authorize this
combination. Preview the staff operation and apply only after review.

The importer records historical evidence without moving money or restoring
stock. Fulfillment remains blocked. Use `reconcile-historical-payments.mjs` and
`reconcile-refunds.mjs` with authorized evidence. Neither authorizes cutover.
Protect manifests and outputs as private merchant data.
