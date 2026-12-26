# M16 bounded order reconciliation

Compare the output of `migration-order-plan.mjs` with TanCommerce staff order reads. The [WooCommerce 11.4.1 mapping](./m16-order-mapping.md) supports a narrow set of unadjusted orders.

```sh
node scripts/woocommerce-parity/reconcile-orders.mjs plan.json order-mappings.json target-orders.json
```

Supply the complete plan, an array of explicit mappings and an array of `tancommerceGetAdminOrder` result objects. The operation requires staff access and the host's per-order authorization. Save the result objects from successful authorized calls, excluding the HTTP response envelope. Each mapping contains `sourceOrderId`, `sourceStatus`, `targetOrderId` and `expectedStatus`. Review the source-to-target identity and status mapping independently before comparison. No mapping is inferred from order numbers.

The comparison checks exact variant quantities and unit amounts, currency, total, explicitly mapped status, recorded refund amounts. Missing or extra target records and duplicate identities block a match. Totals are reported in minor units per currency. Exit 0 means the supplied records match these checks, 1 means differences exist, and 2 means invalid or blocked inputs. Protect all files as private merchant data.

The staff view does not establish customer identity, source authenticity, tax, shipping or fee breakdown, payment capture, inventory, fulfillment, or extension data. A match does not establish complete target-store coverage, perform writes, or authorize cutover. Authorized import, independent identity and financial reconciliation, host restore and provider verification remain separate gates.
