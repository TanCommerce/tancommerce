# M16 unpaid historical orders with one coupon

The WooCommerce 11.4.1 planner supports pending, unpaid orders with one
non-shipping coupon and no tax, shipping, fees or refunds. It verifies the
source coupon total and each line's original and discounted amounts. Multiple
coupons, missing allocations and unmapped rules remain unsupported.

```sh
node scripts/woocommerce-parity/migration-historical-discount-orders.mjs /protected/manifest.json
```

Use the [guest](./m16-historical-guest-orders.md) or
[account](./m16-historical-account-orders.md) manifest. Add `couponRules`
with `sourceCode`, `targetCode`, `discountType`, `ruleRevision` and
`freeShipping: false`. The normalized source and target codes must match.
The type and revision must be established from independently reviewed records.
Account orders also require `accountOwners`.

Submit the preview to `tancommerceImportHistoricalDiscountOrders` as staff.
The host must configure `authorizeDiscountMigration` and verify the source,
variant and account bindings, coupon rule revision and allocations within the
supplied transaction. Set `apply: true` only after review.

The importer stores the coupon and line allocations in the native pricing
snapshot without executing a current coupon rule. It blocks fulfillment and
creates no payment or inventory reservation. Reconcile the authorized
`tancommerceGetAdminOrderMigrationEvidence` response using the
[financial comparison](./m16-order-financial-reconciliation.md). Changed imports
and edited targets block retry. Cutover and provider verification remain
separate gates.
