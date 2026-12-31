# M16 captured shipping with historical adjustments

The WooCommerce 11.4.1 planner supports one untaxed shipping charge together
with one mapped coupon, exclusive line tax, or both. Payment observations must
match the full captured amount, including shipping. The shipping method and
amount, coupon revision and line allocations, and tax rates remain separate
historical evidence.

```sh
node scripts/woocommerce-parity/migration-historical-paid-orders.mjs /protected/manifest.json
node scripts/woocommerce-parity/migration-historical-shipping-adjusted-refunded-orders.mjs /protected/manifest.json
```

Use the [paid manifest](./m16-historical-paid-orders.md), the
[coupon and tax mappings](./m16-historical-discount-tax-orders.md), and the
[shipping fields](./m16-historical-shipping-orders.md). For a refund, include
the [independent refund observations](./m16-historical-refunded-orders.md).
The mixed refund group planner also accepts this combination.

Configure `orderAdministration.authorizePaidShippingAdjustedMigration`. The
host must verify the complete source order, catalog and account binding, capture
and provider environment, shipping details, coupon rule and tax allocations,
and any refund against independent records in the supplied transaction. Other
grants cannot authorize this combination. Review the preview before applying
it through the staff import operation.

Use authorized migration evidence with `reconcile-historical-payments.mjs` and,
for refunded orders, `reconcile-historical-refunds.mjs`. Imports do not move
money, purchase shipping, restore inventory or create checkout attempts.
Fulfillment remains blocked. Taxed shipping, multiple shipping charges, inclusive
or compound tax, itemized refunds and multiple refunds remain unsupported.
These comparisons do not authorize cutover. Protect manifests and outputs as
private merchant data.

For shipping tax allocations, see [historical taxed shipping](./m16-historical-taxed-shipping.md).

## Unpaid orders

The same planner supports pending unpaid orders when the source has no payment
or refund evidence. Run the shipping adjustment planner directly against that
manifest.

```sh
node scripts/woocommerce-parity/migration-historical-shipping-adjusted-orders.mjs /protected/manifest.json
```

Configure `orderAdministration.authorizeShippingAdjustedMigration` and submit
the preview to `tancommerceImportHistoricalShippingAdjustedOrders`. The host
must verify shipping, the coupon rule and tax allocations, and any account
binding in the supplied transaction. The operation requires its own grant and
leaves orders unpaid and fulfillment blocked. Use authorized migration evidence
and the [financial comparison](./m16-order-financial-reconciliation.md) to
verify the result. No checkout or inventory reservation is created.
