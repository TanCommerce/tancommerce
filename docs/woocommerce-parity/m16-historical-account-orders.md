# M16 unpaid historical account orders

The WooCommerce 11.4.1 planner supports pending, unadjusted account orders
with explicit variant and customer mappings. It preserves placement time,
currency, quantities, unit prices and optional billing email. It rejects
unmapped addresses, notes, metadata, taxes, payment methods and paid orders.

```sh
node scripts/woocommerce-parity/migration-historical-account-orders.mjs /protected/manifest.json
```

The manifest contains `sourceKey`, `source`, `mappings` and `accountOwners`.
Each ownership row contains `sourceCustomerId`, `targetCustomerId` and
`shopperOwner`. The target must match the corresponding customer mapping.
Ownership mappings must be one-to-one and independently verified by the host.
Email is never used to establish identity. Protect the manifest and output as
private merchant data.

Submit the reviewed request to `tancommerceImportHistoricalAccountOrders`
as authorized staff. Preview is the default. Set `apply: true` after review.
The host must explicitly configure `orderAdministration.authorizeAccountMigration`.
Verify the source, order, variants, target customer and resolved shopper owner
against trusted host records inside the supplied transaction. The guest grant
does not enable account imports. Writable atomic CMS Postgres storage with
collection locks is required.

Imports create private pending, unpaid orders with fulfillment blocked.
They do not charge, reserve inventory, send mail or create checkout attempts.
The host must configure `resolveShopperKind` to return `account` for the
verified shopper identity. Only the host-resolved signed-in account can read
imported orders or include
them in its commerce export. The private owner key is derived from the store
and resolved shopper identity. Changed imports or edited targets block retry. Imports missing the native pricing
snapshot require reconciliation before retry.
Historical fulfillment, refunds, payment restoration, address migration and
cutover remain outside this slice.

The [CMS tests](../../packages/core/tests/historical-order-import.test.ts)
cover grants, isolation, retries and mixed order pagination. The
[planner tests](../../scripts/woocommerce-parity/migration-historical-guest-orders.test.mjs)
cover explicit ownership mappings.
