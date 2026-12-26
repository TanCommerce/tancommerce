# Paid cart completion

WooCommerce 11.4.1 clears the saved cart after successful payment and preserves
it while payment is unresolved. The [cart functions](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/includes/wc-cart-functions.php)
and [checkout recovery](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/src/Internal/Checkout/PaymentRecovery.php)
were compared on 2026-12-26.

TanCommerce records the server-observed cart revision at confirmation.
Successful Stripe and registered-provider settlement clears the cart only
when stock allocation succeeds and the same cart revision is still present.
A later cart edit, pending authoring change, missing legacy revision or
unavailable cart leaves the cart intact. Replayed settlement does not clear
subsequent items. Failed or unverified payments do not clear the cart.

The local checkout tests cover captured payments, changed carts, replay and
registered-provider settlement. Zero-total checkout already clears the cart
on order creation. Independent host and provider verification remain open.
This bounded behavior does not establish full checkout parity.
