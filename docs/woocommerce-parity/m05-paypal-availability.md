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

## Migration assessment

The local [assessment](../../scripts/woocommerce-parity/assess-paypal-migration.mjs)
models the pinned `should_load` policy without changing the source store. Supply
the stored `_should_load` value as `shouldLoad` and the enabled setting as
`enabled`, each as a Woo `yes` or `no` string. Use an empty string for an
uninitialized policy. Export all orders with their IDs and payment method IDs,
including historical orders when the gateway is disabled.

```json
{
  "woocommerceVersion": "11.4.1",
  "paypal": { "enabled": "no", "shouldLoad": "" },
  "orders": [{ "id": 123, "payment_method": "paypal" }]
}
```

```sh
node scripts/woocommerce-parity/assess-paypal-migration.mjs /protected/snapshot.json
```

The command also accepts standard input. Exit 0 means no PayPal integration or
historical-order blocker was found in the supplied records. Exit 1 reports a
PayPal integration or reconciliation blocker. Exit 2 rejects invalid input.
Every report keeps `canCutOver` false. The tool cannot authenticate the export,
prove that all orders were included, or establish a provider capture. Protect
the report because it contains source order IDs.

An initialized stored policy takes precedence over the presence of orders when
deciding whether to load, except that an enabled gateway always loads. Existing
PayPal orders still require reconciliation even when the stored policy is
`no`. Retain access to the original provider for historical refunds. The
assessment does not configure a gateway, move payments, or import orders.
A provider-specific integration and independently verified historical payment
observations remain separate gates.
