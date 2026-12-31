# M16 adjusted order financial comparison

The [WooCommerce 11.4.1 order REST reference](https://woocommerce.github.io/woocommerce-rest-api-docs/#order-properties)
provides the source fields used here. This comparison covers exclusive-price
orders with `prices_include_tax: false` and nonnegative fees, shipping, coupon discounts and tax. It checks
source arithmetic, explicit variant and order identities, line quantities and
original unit prices, allocated discounts and tax amounts, fee names and
amounts, shipping totals and the payable total.

Read each target through the host-authorized
`tancommerceGetAdminOrderMigrationEvidence` operation. Save the successful
response's `result` as a target entry. The operation requires staff order-read
access and the host's authorization for that order. It returns financial fields
and omits customer and payment credentials. For captured historical imports it
also returns private payment reference and observation fields for reconciliation.
Treat these results as private merchant data. Protect the resulting files as
private merchant data.

Create a manifest with `source` containing `woocommerceVersion`,
`currencyDecimals` and `orders`, `mappings` containing `variants` and
`orders`, and `targets` containing the authorized results. Order mappings
contain `sourceOrderId`, `sourceStatus`, `targetOrderId` and
`expectedStatus`. Variant mappings contain `productId`, `variationId` and
`targetVariantId`. The [test fixture](../../scripts/woocommerce-parity/reconcile-order-financials.test.mjs)
shows a complete example.

```sh
node scripts/woocommerce-parity/reconcile-order-financials.mjs /protected/manifest.json
```

Exit 0 means the supplied financial fields match, exit 1 means a mismatch or
unsupported record, and exit 2 means invalid input. Refunds, inclusive tax,
negative fees, duplicate variant lines and unsupported currency precision
block this comparison. Tax rate identities, coupon codes, shipping methods,
customer ownership, payment capture, fulfillment and refund history require
separate evidence. The comparison does not import orders, authenticate files
or authorize cutover. The combined rehearsal accepts these observations as
`orderFinancialEvidence` and checks order, payment and ownership evidence
separately.

The [historical fee importer](./m16-historical-fees.md) uses this comparison for positive untaxed fee lines.
