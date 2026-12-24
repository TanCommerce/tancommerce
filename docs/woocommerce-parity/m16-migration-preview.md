# WooCommerce migration rehearsal preview

The repository includes a read-only, local audit of a WooCommerce 11.4.1
REST snapshot. It checks source identities, supported product relationships,
order references and monetary totals. It never contacts a store or writes
TanCommerce records. See the [WooCommerce REST API documentation](https://woocommerce.github.io/woocommerce-rest-api-docs/)
for the source product, variation, customer, order and refund representations.
The reference was checked on 2026-12-23.

Run the preview against an authorized, locally protected snapshot.

```sh
node scripts/woocommerce-parity/migration-preview.mjs /path/to/snapshot.json
```

The command also accepts JSON on standard input. It exits with 0 for a
structurally valid preview, 1 when records are unmapped, and 2 when the input
cannot be validated. A zero exit does not authorize a cutover.

## Snapshot format

The snapshot contains `woocommerceVersion`, `currencyDecimals`, and arrays
named `products`, `variations`, `customers`, `orders`, and `refunds`.
Products, customers and orders use their WooCommerce REST objects. Variations
use `{ "parentId": 2, "data": { "id": 3 } }` and refunds use
`{ "orderId": 5, "data": { "id": 7, "amount": "2.34" } }`.
The wrapper IDs retain the parent context of the corresponding REST endpoint.
Declare precision explicitly, for example `{ "USD": 2, "JPY": 0 }`.
Order money fields are decimal strings and line items require product and
variation IDs and positive integer quantities. Guest orders use customer ID 0.

The report lists source, planned and unmapped counts, row-level diagnostic
codes, and separate source and planned totals in minor units for each currency.
Totals cover valid, uniquely identified monetary records. Invalid or ambiguous
records require review. The report contains source IDs, so protect it with
the same care as the source snapshot.

## Limits and release gates

This preview supports simple and variable product identities, variation
relationships, customer identities, standard order statuses and order-level
refund amounts. A planned row establishes only the checks above. Product
fields, stock, tax rates and line-level tax/refund details, addresses, customer
credentials, payment tokens, downloadable entitlements, plugin metadata and
extension data are outside this preview. The tool does not produce importable
records or reconcile an actual target store. Cutover remains disabled.

M16 still requires complete field mapping, authorized target writes with
idempotency, source-to-target count and currency reconciliation, permission
tests, a backup and restore rehearsal, representative host verification and
separately authorized provider and cutover checks.
