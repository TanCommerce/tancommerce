# M16 bounded order mapping preview

The local planner maps WooCommerce 11.4.1 REST order lines to explicitly supplied target variant IDs. The [WooCommerce order reference](https://woocommerce.github.io/woocommerce-rest-api-docs/#order-properties) was checked against the pinned baseline on 2026-12-26.

```sh
node scripts/woocommerce-parity/migration-order-plan.mjs snapshot.json mappings.json
```

Supply a protected local snapshot with `woocommerceVersion`, `currencyDecimals` and `orders`. The mappings file contains `variants` entries with `productId`, `variationId` (zero for a simple product) and `targetVariantId`, plus `customers` entries with `sourceId` and `targetId`. Establish target IDs from an authorized target export and review their identity matches before using the plan. Guest orders use customer ID zero.

The default planner supports at most 5,000 orders in supported two-decimal currencies. It requires explicit zero discounts, shipping and tax, empty refund, fee, shipping and coupon lines, and exact line totals divisible by quantity. It rejects duplicate identities and unknown mappings. Any rejected order suppresses the entire mapped order list. Exit 0 means a plan was produced, 1 means blocked and 2 means invalid input. Protect both inputs and the output as private store data.

The plan preserves source status as evidence and makes no claim about payment capture. It omits customer contact details, addresses and payment credentials. It does not write orders or establish payment, inventory or fulfillment state. An authorized, idempotent target importer, reconciliation, refund and adjustment mapping, host restoration and provider verification remain required for M16.

[Customer reconciliation](./m16-customer-reconciliation.md) checks the explicit host identity mapping separately.

For adjusted orders, call `planWooOrders` with
`{ financialEvidence: authorizedOrderEvidence }` as its third argument.
The [financial comparison](./m16-order-financial-reconciliation.md) must pass
for the entire snapshot before the planner includes adjustments. The combined
rehearsal accepts the same evidence. The CLI remains limited to unadjusted
orders unless invoked through the combined rehearsal.
