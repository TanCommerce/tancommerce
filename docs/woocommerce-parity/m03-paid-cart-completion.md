# Checkout payment-required and zero-total order behavior

WooCommerce 11.4.2 was reviewed on 2027-01-02 against the classic checkout
[`WC_Checkout`](https://github.com/woocommerce/woocommerce/blob/11.4.2/plugins/woocommerce/includes/class-wc-checkout.php),
the Store API
[`CheckoutTrait`](https://github.com/woocommerce/woocommerce/blob/11.4.2/plugins/woocommerce/src/StoreApi/Utilities/CheckoutTrait.php),
and the tagged
[classic checkout tests](https://github.com/woocommerce/woocommerce/blob/11.4.2/plugins/woocommerce/tests/php/includes/class-wc-checkout-test.php).
Both checkout paths support orders that do not require payment without creating
a provider charge. The 11.4.2 tests cover zero-total saved-cart clearing and
reject a cancelled, unpaid, non-zero order from being completed without
payment. An unpaid on-hold non-zero order remains unpaid.

## Paid checkout cart clearing

WooCommerce clears the saved cart after successful payment and preserves it
while payment remains unresolved. The tagged
[`wc-cart-functions.php`](https://github.com/woocommerce/woocommerce/blob/11.4.2/plugins/woocommerce/includes/wc-cart-functions.php)
and
[`PaymentRecovery.php`](https://github.com/woocommerce/woocommerce/blob/11.4.2/plugins/woocommerce/src/Internal/Checkout/PaymentRecovery.php)
are the source references for cart clearing and recovery behavior.

TanCommerce records the server-observed cart revision at confirmation.
Successful Stripe and registered-provider settlement clears the cart only
when stock allocation succeeds and the same cart revision is still present.
A later cart edit, pending authoring change, missing legacy revision or
unavailable cart leaves the cart intact. Replayed settlement does not clear
subsequent items. Failed or unverified payments do not clear the cart.
Local checkout tests cover captured payments, changed carts, replay and
registered-provider settlement. Independent host and provider verification
remain open.

TanCommerce's quote computes the payable amount from server-owned product
prices and trusted adjustments. A negative result is rejected before an order
or stock movement is written. A zero-total checkout completes without
contacting Stripe, records `no_payment_required`, returns the same order on
retry, updates inventory once, clears the completed cart and remains private to
the owning shopper. Positive-total checkouts continue through the configured
payment provider and verified settlement path.

The local tests in
[`checkout-payment.test.ts`](../../packages/core/tests/checkout-payment.test.ts)
cover these bounded core cases. They do not prove a representative TanStack CMS
host, provider-backed positive-total acceptance, or released-consumer behavior.
The evidence index records `CAT-024` and `PAY-18` as
`bounded_local_evidence` for WooCommerce 11.4.2. No complete checkout parity
claim follows from these tests alone.
