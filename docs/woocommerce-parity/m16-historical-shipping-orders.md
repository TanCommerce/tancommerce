# M16 unpaid historical orders with shipping

The bounded WooCommerce 11.4.1 planner supports one positive, untaxed shipping
charge on an otherwise unadjusted pending unpaid order. It checks the source
line amount against the shipping total and the complete order arithmetic.
The source method ID, title and instance ID are retained as private historical
evidence. Tax, discounts, fees, multiple shipping lines, shipping metadata,
paid orders and unmapped addresses remain unsupported.

```sh
node scripts/woocommerce-parity/migration-historical-shipping-orders.mjs /protected/manifest.json
```

Use the [guest](./m16-historical-guest-orders.md) or
[account](./m16-historical-account-orders.md) manifest. Account orders also
require reviewed `accountOwners` mappings. Submit the preview request to
`tancommerceImportHistoricalShippingOrders` as authorized staff. The host
must configure `authorizeShippingMigration` and verify the source, variants,
shipping details and any account binding within the supplied transaction.
Other migration grants do not enable this operation.

The importer records the historical charge in the native pricing snapshot.
It leaves fulfillment blocked and does not purchase shipping, charge a
customer, reserve inventory or create a checkout attempt. A signed-in account
can read its verified orders through the existing shopper history surface.

Use `tancommerceGetAdminOrderMigrationEvidence` and the
[financial comparison](./m16-order-financial-reconciliation.md) to verify the
recorded amounts. The method remains historical and cannot initiate fulfillment.
Changed imports and edited targets block retry. Cutover and provider verification
remain separate gates.
