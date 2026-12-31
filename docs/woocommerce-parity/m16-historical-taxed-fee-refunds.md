# M16 historical refunds with exclusive fee taxes

The WooCommerce 11.4.1 planner supports one independently observed amount-only
refund on a fully captured order with positive, non-compound fee taxes. It also
supports the [combined historical adjustments](./m16-historical-taxed-fees.md)
for shipping, product tax and coupons. The refund applies to the order as a
whole and has no item or tax allocation.

```sh
node scripts/woocommerce-parity/migration-historical-taxed-fee-refunded-orders.mjs /protected/manifest.json
```

Use the [historical refund manifest](./m16-historical-refunded-orders.md) and
the fee tax mappings in the combined guide. Configure
`orderAdministration.authorizePaidTaxedFeeRefundMigration` to independently
verify the source order, account, catalog, fee and other tax allocations,
shipping and coupon if present, original capture, provider account and
environment, and successful refund evidence in the supplied transaction.
Other grants cannot authorize this combination.

Preview the staff operation before applying. The importer records historical
evidence and blocks fulfillment. It does not issue a refund, restore stock or
create a checkout attempt. Compare the authorized results with
`reconcile-historical-payments.mjs` and `reconcile-historical-refunds.mjs`.
Neither authorizes cutover.

Multiple or itemized refunds, refund reasons, compound taxes, inclusive pricing
and production cutover remain outside this planner. Protect all manifests and
outputs as private merchant data.
