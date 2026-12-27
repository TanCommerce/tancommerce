# Trusted checkout fees

PRICE-011 compares the [WooCommerce cart totals fee calculation](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/class-wc-cart-totals.php#L869).
The 11.4.1 comparison and inherited source are recorded in the
[versioned index](./core-11-4-1-evidence-index.md).

The host supplies trusted fee adjustments. TanCommerce validates their
amounts and tax breakdowns, includes them in the quote and persists them in
the order snapshot. The starter presents the supported fee and tax totals.
The host remains responsible for its fee policy and tax calculation.

`packages/core/tests/checkout-fees.test.ts` covers taxable and non-taxable
fees, invalid and overflowing totals, quote changes, rejection of client
adjustments and persistence after a simulated Stripe webhook. It also
confirms marketplace checkout rejects fees until allocation is supported.
`packages/starter/tests/tax-display.test.ts` covers presentation and
escaping of fee names.

This is bounded local evidence. It does not establish marketplace fee
allocation, a live provider charge, host-specific fee policy or released
consumer behavior.
