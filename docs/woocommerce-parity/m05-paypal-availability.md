# PayPal gateway availability

WooCommerce 11.4.1 [loads its bundled PayPal gateway](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/includes/class-wc-payment-gateways.php#L85-L120).
Its [legacy loading policy](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/includes/gateways/paypal/class-wc-gateway-paypal.php#L935-L965)
keeps the gateway loaded when enabled or when the stored policy requires it.
The initial stored policy also considers existing PayPal orders.

TanCommerce has no bundled PayPal adapter or automatic conversion of PayPal
Standard orders. An unconfigured route is rejected with
`PAYMENT_PROVIDER_UNAVAILABLE`. A configured route whose provider or account
cannot satisfy the requested checkout returns `NOT_CONFIGURED` with the same
reason. Neither case falls back to another gateway or starts a payment.

The local provider checkout test covers both PayPal identifiers and checks that
no other provider is invoked. A supported PayPal adapter, historical order
reconciliation, merchant setup, provider sandbox verification and released-host
acceptance remain open. The host must retain access to the original provider
for historical refunds and reconciliation before migrating such orders.
