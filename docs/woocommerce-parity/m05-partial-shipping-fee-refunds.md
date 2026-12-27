# Partial shipping and fee refunds

The [WooCommerce refund guide](https://woocommerce.com/document/woocommerce-refunds/) describes editing refund amounts and tax for order items. The [11.4.1 refund implementation](https://github.com/woocommerce/woocommerce/tree/11.4.1/plugins/woocommerce/includes) is the versioned reference. This increment covers partial gross shipping and fee amounts for single-store refunds. Tax is allocated automatically from the remaining saved tax buckets. Staff cannot override individual tax amounts.

Staff select shipping or fees and enter positive amounts in currency minor units. The server checks the order snapshot and refund ledger, bounds each amount, and allocates tax proportionally using integer arithmetic. Multiple tax buckets use the largest remainder to allocate the rounded total. A final refund closes the remaining tax exactly. Pending and unknown provider refunds reserve their allocations. The request digest binds the selected amounts for retries.

Local acceptance covers partial and final refunds, multiple tax buckets, invalid and excessive amounts, mismatched request digests, and the admin form. See [component tests](../../packages/core/tests/order-refund-components.test.ts), [Stripe refund tests](../../packages/core/tests/order-stripe-refund.test.ts), and [admin tests](../../packages/starter/tests/admin-orders-screen.test.ts).

Provider and independent host verification remain open. Fractional quantities, manually overridden tax buckets, and marketplace refund allocation are outside this increment. No released-artifact or core parity claim follows from these tests.
