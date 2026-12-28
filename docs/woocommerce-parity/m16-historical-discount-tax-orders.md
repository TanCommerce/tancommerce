# M16 unpaid historical orders with a coupon and exclusive tax

The WooCommerce 11.4.1 planner supports one non-shipping coupon with exclusive
line tax. It checks original and discounted line amounts, the tax removed by the
coupon, remaining tax by rate, coupon totals and the order total. It rejects
shipping, fees, refunds, inclusive or compound tax and unmapped identities.

```sh
node scripts/woocommerce-parity/migration-historical-discount-tax-orders.mjs /protected/manifest.json
```

Supply the [coupon](./m16-historical-discount-orders.md) and
[tax](./m16-historical-tax-orders.md) mappings in the same manifest.
Account orders also require the reviewed account ownership mapping.

The host must explicitly configure `authorizeDiscountTaxMigration` and verify
both the coupon rule and tax rate allocations, variants and any account binding
in the supplied transaction. Submit the preview to
`tancommerceImportHistoricalDiscountTaxOrders` as authorized staff and apply
only after review. The other migration grants do not enable this operation.

The native pricing snapshot records tax on the discounted line amounts.
Fulfillment remains blocked. No payment or inventory reservation occurs.
The [financial comparison](./m16-order-financial-reconciliation.md) can verify
the authorized admin evidence against the original source. Provider verification
and cutover remain separate gates.
