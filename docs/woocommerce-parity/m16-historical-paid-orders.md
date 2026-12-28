# M16 captured historical orders

The WooCommerce 11.4.1 planner supports processing orders with a single fully
captured payment and tax-exclusive line totals. Supported adjustments are a
single untaxed shipping charge, one mapped coupon, or mapped exclusive line taxes
with or without that coupon. It requires a
separate, independently reviewed payment observation for every order. The
[example manifest](../../scripts/woocommerce-parity/fixtures/historical-paid.json)
contains synthetic data only.

```sh
node scripts/woocommerce-parity/migration-historical-paid-orders.mjs /protected/manifest.json
```

Provide the same source, variant mappings and optional account ownership
mappings described in the [account guide](./m16-historical-account-orders.md).
Each payment observation includes the source order ID, provider namespace,
reference, source method and transaction ID, capture time, observation time,
evidence reference, captured minor-unit amount, currency and captured status.
The provider namespace must distinguish accounts and environments where
references can overlap. Protect manifests and output as private merchant data.

Review the preview and submit its request to
`tancommerceImportHistoricalPaidOrders` as authorized staff. Configure
`orderAdministration.authorizePaidMigration` explicitly for unadjusted orders.
For orders with shipping, configure `authorizePaidShippingMigration` separately
and verify the method, instance and charge. For exclusive line taxes, configure
`authorizePaidTaxMigration` and verify the mapped rate identities, classes and
allocations. The manifest uses the same `taxRates` and `taxClasses` mappings as
the [unpaid tax guide](./m16-historical-tax-orders.md).
For a coupon, configure
`authorizePaidDiscountMigration` or, when tax is present,
`authorizePaidDiscountTaxMigration`. Verify the coupon rule revision and exact
line allocations. Supply the `couponRules` mapping described in the
[unpaid coupon guide](./m16-historical-discount-orders.md). The host must
independently verify the source order and all supplied fields, catalog mappings,
account ownership and the provider observation, including store, provider
account, environment, capture status and uniqueness against existing live
payments. Recheck the grant in the supplied transaction. Set `apply: true`
only after review. Atomic CMS storage with collection locks is required.

The importer creates private paid orders with fulfillment blocked. It does not
create checkout attempts, charge, reserve inventory or link a live refund
workflow. A changed import or edited target requires reconciliation. Payment
references cannot be reused by another imported order in the store.

Read each target with `tancommerceGetAdminOrderMigrationEvidence` using
authorized staff access. Compare the returned evidence with the reviewed
manifest using a JSON object containing `manifest`, `mappings` (sourceOrderId
and targetOrderId), and `targets` (the returned results).

```sh
node scripts/woocommerce-parity/reconcile-historical-payments.mjs /protected/comparison.json
```

A match confirms stored evidence against the supplied observations. It cannot
verify a provider independently or authorize cutover. Refunded, partially
captured, completed, stacked coupons, shipping combined with other adjustments,
and unsupported payment methods require separate
mapping and verification. Use the [financial comparison](./m16-order-financial-reconciliation.md)
for line and total reconciliation as well.
