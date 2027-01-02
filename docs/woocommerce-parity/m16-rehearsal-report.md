# M16 combined migration rehearsal

The read-only coordinator runs bounded WooCommerce 11.4.2 planners and
reconciliation tools, with reviewed 11.4.1 comparison history, against one
protected local manifest. It never connects to a store or payment provider and
never authorizes cutover.

```sh
node scripts/woocommerce-parity/migration-rehearsal.mjs /protected/rehearsal.json
```

Exit 0 means the supplied bounded checks passed. Exit 1 means a check was
blocked or a mismatch was found. Exit 2 means the manifest could not be read
or validated. The CLI accepts one file of at most 32 MiB and at most 5,000
records per section. Keep the manifest and underlying exports private.

## Manifest

Use `mappingVersion` and `sourceSnapshotRef` as opaque references to the
independently reviewed mapping and source export. Supply the following fields.

- `source` contains the [snapshot fields](./m16-migration-preview.md),
  including explicit `products`, `variations`, `customers`, `orders`,
  `refunds`, `taxRates`, `downloadPermissions`, `currencyDecimals` and
  `woocommerceVersion`. `downloadPermissions` is an array and remains empty
  when no historical permissions are being reconciled.
- `productOptions` contains the confirmed `currency` and
  `priceBasis: "exclusive"` used by the [product converter](./m16-simple-product-mapping.md).
  `knownTaxClasses` lists the target's existing nonstandard tax-class slugs.
- `mappings.variants` contains `productId`, `variationId` and
  `targetVariantId`. `mappings.customers` contains `sourceId` and
  `targetId`. `mappings.orders` and `mappings.refunds` use the
  [order](./m16-order-reconciliation.md) and
  [refund](./m16-refund-reconciliation.md) mapping formats.
- `targets.products` is an array of complete authenticated simple-product
  export responses with non-overlapping selections. Use the staff export's
  `skus` selection for source products, excluding unrelated host products
  and variable parents. Keep the full response for each selection. `targets.taxRates` is the
  authenticated tax export response, or null when the source has no rates.
- `targets.catalogBindings` records independently observed `productId`,
  `targetVariantId`, `sku`, `observedAt` and `evidenceRef` for each
  source product or variation. For variations, include `variationId`.
  Read the target variant and its SKU from the host.
- For variable products, provide `variableCatalog` with `mappings`, `options`
  and `targets` as described in the [variable catalog guide](./m16-variable-catalog-migration.md).
  Its currency and price basis must match `productOptions`. Include each
  variation in `mappings.variants` and `targets.catalogBindings`.
- For recommendations crossing between simple and variable products, include
  the source link arrays for every product of the corresponding type. A linked
  simple product's catalog binding must also contain its observed
  `targetProductId`. The complete staff product export must include the
  matching `bindings` entry with `productId`, `variantId` and `sku`.
  The coordinator uses those identities to verify the variable catalog's
  reviewed simple targets. Supply `variableCatalog.targets.linkedProducts`
  as described in the [variable catalog guide](./m16-variable-catalog-migration.md).
  Variable parent links in the simple export require a unique published
  parent SKU. Missing or inconsistent cross-type bindings block rehearsal.
- `targets.customers` contains [host identity observations](./m16-customer-reconciliation.md).
  `targets.orders` contains complete authorized staff order reads.
  `targets.payments` contains [payment observations](./m16-order-payment-reconciliation.md).
- For adjusted orders, supply `orderFinancialEvidence` as the array of
  authorized [financial evidence](./m16-order-financial-reconciliation.md)
  responses. The coordinator verifies ordinary source orders against it before
  planning adjusted orders. Payment and ownership checks remain required.
- For supported historical refunded orders,
  supply `historicalRefunds` with the `sourceKey`, payment observations,
  refund observations and any applicable shipping, tax and coupon mappings
  described in the [historical refund guide](./m16-historical-refunded-orders.md).
  Supply `targets.historicalOrderEvidence` from authorized
  `tancommerceGetAdminOrderMigrationEvidence` reads. Keep the complete
  `tancommerceGetAdminOrder` results in `targets.orders`, and provide the
  same source and target order IDs in both order and refund mappings.
  Keep `targets.payments` for ordinary orders only because historical capture
  observations are checked separately. Any `orderFinancialEvidence` applies
  to ordinary orders only. The coordinator compares line items,
  capture evidence, refund evidence, ledger method, amount and timestamp,
  and the independently observed ownership binding.
  Different supported historical adjustment shapes can share one rehearsal.
  Their evidence is grouped and checked for duplicate payment and refund
  references across groups.
- When `source.downloadPermissions` contains records, provide
  `downloadEntitlements.orders` and `downloadEntitlements.assets` with reviewed
  one-to-one ownership, target order, purchased quantity and private asset
  mappings. The coordinator reconciles those permissions against
  `targets.downloadGrants`, the complete matching `targets.orders` records and
  each order's `downloadSnapshot`. It checks source status and amount against
  the mapped source and target orders. A missing mapping or target record blocks
  the check. The standard WooCommerce customer-download REST response omits the
  original limit and consumed count, so exact history requires a separately
  reviewed source export. The coordinator does not authenticate that export or
  create target grants.
- Refund mappings must identify the same target order as `mappings.orders` for
  each source order. Duplicate order identities and mismatched bindings block
  the refund check even if amounts happen to match.
- `targets.orderBindings` contains `sourceOrderId`, `targetOrderId`,
  `targetCustomerId` (null for a guest), `observedAt` and `evidenceRef`.
  Obtain ownership from the host's authorized identity binding. Staff order
  reads alone do not prove shopper ownership.

Observation timestamps use UTC ISO strings with milliseconds. References
identify separately retained evidence and must contain no credentials.
The [executable fixture](../../scripts/woocommerce-parity/migration-rehearsal.test.mjs)
shows the full shape. The [CMS restore test](../../packages/core/tests/migration-catalog-tax-restore.test.ts)
runs the coordinator against actual restored product and tax exports.
The [mixed catalog test](../../packages/core/tests/variable-catalog-import.test.ts)
imports both product types, exports the selected simple product through the
staff operation, and reads CMS documents to verify links in both directions.
It also checks that duplicate export bindings block the rehearsal.

## Limits

The coordinator does not authenticate supplied files, confirm source export
completeness, create CMS records, or establish provider settlement. Historical
download permission exports require WooCommerce-side access to permission
counts and current state beyond the standard REST response. Variable products require
the separate bounded mapping and host observations. Adjusted orders require
the separate financial evidence. The historical refund path supports one
amount-only refund per order within the documented planner boundaries.
Itemized or multiple refunds remain unsupported. Use the individual
[refund comparison](./m16-refund-reconciliation.md) to investigate other
historical refunds. Empty snapshots cannot pass.

`canCutOver` is always false. A passing local report still requires independent
source and identity review, host authorization tests, backup and rollback
rehearsal, provider and extension verification, and separate cutover approval.
