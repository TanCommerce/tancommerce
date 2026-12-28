# M16 unpaid historical guest orders

The bounded [WooCommerce 11.4.1 order mapping](./m16-order-mapping.md) can
prepare pending, unadjusted guest orders for the native importer. The planner
requires an explicit unpaid source, no selected payment method, no tax or
adjustments, and exact variant mappings. It preserves the placement time,
currency, quantities, unit prices and optional billing email. It blocks
unmapped address fields, notes, tax lines and metadata. Historical product
names and source order numbers are not imported as display fields.

```sh
node scripts/woocommerce-parity/migration-historical-guest-orders.mjs /protected/manifest.json
```

The manifest contains `sourceKey`, `source` with the pinned Woo snapshot,
and `mappings` with explicit `variants` and `customers` arrays. Review the
output and submit its `request` to `tancommerceImportHistoricalGuestOrders`
as authenticated staff. The default is preview. Set `apply: true` only after
review. Protect inputs and outputs as private merchant data.

The host must configure `orderAdministration.authorizeMigration` explicitly.
It receives the current staff session, request, transaction, source key,
source order ID, generated target order ID and variant IDs. Verify the source
and all variants belong to the authorized store before granting access. Normal
order-read authorization remains separate. Writable atomic CMS Postgres storage
with collection locks is required.

The importer creates private pending, unpaid orders with fulfillment blocked.
It never charges, reserves inventory, sends mail, creates checkout attempts,
or grants shopper access. The importer records the verified unadjusted subtotal and zero adjustments in the native pricing snapshot. The authorized migration evidence operation can be compared with the Woo financial reconciliation tool.
Repeating an unchanged import is safe. A changed
payload or edited target blocks retry. [Account orders](./m16-historical-account-orders.md) require a separate host grant. Adjusted or paid orders,
refunds, addresses and historical fulfillment need additional mapping and
authorization. Do not treat this import as payment or cutover evidence.

The [CMS tests](../../packages/core/tests/historical-order-import.test.ts)
cover preview, import, retries, conflicts, authorization, concurrency and the
planner-to-API path.
