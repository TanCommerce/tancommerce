# M16 unpaid historical orders with exclusive line tax

The WooCommerce 11.4.1 planner supports pending, unpaid orders with exclusive
line tax and no shipping, discounts, fees or refunds. It checks per-line
allocations against source tax lines and order totals. Inclusive tax,
compound rates, mixed adjustments and unknown mappings remain unsupported.

```sh
node scripts/woocommerce-parity/migration-historical-tax-orders.mjs /protected/manifest.json
```

Use the [guest](./m16-historical-guest-orders.md) or
[account](./m16-historical-account-orders.md) manifest. Add `taxRates` entries
with `sourceRateId` and `targetRateId`, and `taxClasses` entries with
`targetVariantId`, `sourceTaxClass` and `targetTaxClass`. The empty string
represents the standard class. Account imports also require `accountOwners`.
The mapping must be independently verified against the target store.

Submit the preview request to `tancommerceImportHistoricalTaxOrders` as
authorized staff. Configure `authorizeTaxMigration` to verify the source,
variants, target rate identities, tax classes, allocations and any account
binding in the supplied transaction. Other import grants do not enable this
operation. Set `apply: true` after review.

The importer preserves the allocations in the native pricing snapshot and
blocks fulfillment. It creates no payment, checkout attempt or inventory
reservation. Verify the resulting authorized migration evidence with the
[financial comparison](./m16-order-financial-reconciliation.md). Changed
imports and edited targets block retry. Provider verification, current tax
calculation equivalence and cutover require separate evidence.
