# Partial shipping and fee refunds

The [WooCommerce refund guide](https://woocommerce.com/document/woocommerce-refunds/) describes editing refund amounts and tax for order items. The [11.4.1 refund implementation](https://github.com/woocommerce/woocommerce/tree/11.4.1/plugins/woocommerce/includes) is the versioned reference. This increment covers partial gross shipping and fee amounts for single-store refunds. Tax is allocated automatically from the remaining saved tax buckets. Staff cannot override individual tax amounts.

Staff select shipping or fees and enter positive amounts in currency minor units. The server checks the order snapshot and refund ledger, bounds each amount, and allocates tax proportionally using integer arithmetic. Multiple tax buckets use the largest remainder to allocate the rounded total. A final refund closes the remaining tax exactly. Pending and unknown provider refunds reserve their allocations. The request digest binds the selected amounts for retries.

Local acceptance covers partial and final refunds, multiple tax buckets, invalid and excessive amounts, mismatched request digests, and the admin form. See [component tests](../../packages/core/tests/order-refund-components.test.ts), [Stripe refund tests](../../packages/core/tests/order-stripe-refund.test.ts), and [admin tests](../../packages/starter/tests/admin-orders-screen.test.ts).

Provider and independent host verification remain open. Fractional quantities, manually overridden tax buckets, and marketplace refund allocation are outside this increment. No released-artifact or core parity claim follows from these tests.

## CMS host verification

On 2026-12-28, the [host verifier](../../packages/starter/scripts/verify-refund-components-host.mjs) passed against built TanCommerce and a temporary TanStack CMS PGlite store. It creates a priced checkout with shipping and a fee, records a synthetic bank-transfer receipt, and submits partial and final refunds through CMS HTTP operations. It checks staff authorization, retry idempotency, conflicting request rejection, and the stored tax allocations. The host supplies a fixed trusted quote for this test. No bank or payment provider is contacted.

Run `vp run --filter tancommerce build` followed by `pnpm --dir packages/starter run refund-components:verify-host`. Independent host and provider verification remain open.
