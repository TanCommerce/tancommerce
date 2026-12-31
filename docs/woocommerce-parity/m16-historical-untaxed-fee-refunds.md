# M16 historical refunds with untaxed fees

The WooCommerce 11.4.1 planner supports one independently verified amount-only
refund on a captured order with positive untaxed fees and optional untaxed
shipping. The refund does not allocate amounts to individual items or fees.

```sh
node scripts/woocommerce-parity/migration-historical-untaxed-fee-refunded-orders.mjs /protected/manifest.json
```

Use the [historical refund manifest](./m16-historical-refunded-orders.md) and
[fee and shipping mappings](./m16-historical-fees.md). Configure
`orderAdministration.authorizePaidUntaxedFeeRefundMigration` to verify the
source order, account, catalog, fees, shipping if present, capture and successful
refund against independently authorized evidence in the supplied transaction.

Preview before applying. The importer records historical evidence and blocks
fulfillment without moving money, restoring stock or creating a checkout
attempt. Compare authorized reads using `reconcile-historical-payments.mjs`
and `reconcile-historical-refunds.mjs`. Neither authorizes cutover.

Taxed fees, discounts, itemized or multiple refunds and production cutover
remain outside this planner. Protect manifests and outputs as private data.
