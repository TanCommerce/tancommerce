# UCP store checkout handoff

The [UCP 2026-04-08 checkout specification](https://ucp.dev/2026-04-08/specification/checkout/#continue-url) requires a continuation URL for buyer escalation. The [WooCommerce 11.4.1 guide](https://developer.woocommerce.com/docs/apis/store-api/ucp) describes guest checkout with payment on the store. Reference reviewed 2026-12-28.

`projectUcpCheckoutHandoff` formats a freshly priced, supported quote for buyer review and payment on the store. It requires a host-provided HTTPS continuation URL on the configured store origin and privacy and terms links. It rejects unsupported quotes and unsafe URLs. It supplies no payment handler and returns `requires_escalation`.

[Local tests](../../packages/core/tests/ucp-checkout-handoff.test.ts) cover the response and rejected URLs. The host must first authorize the private checkout session, negotiate checkout capability and mint a short-lived, owner-bound continuation token. The host must redeem that token safely and revalidate prices, stock and checkout authorization. This helper does not create or persist sessions, issue tokens, install routes, accept payments or complete orders. Session lifecycle, transport signing and released-host verification remain open.

The companion token helpers encrypt the checkout ID with a dedicated 32-byte host secret and bind it to the verified store, shopper and HTTPS origin. Tokens expire after five minutes. They may be verified repeatedly during that window and confer no payment authority. The host must validate the active checkout after redemption, protect the secret, suppress token logging and referrers, and use its normal authenticated checkout flow. Rotation invalidates tokens unless the host deliberately supports an earlier key.

[Token tests](../../packages/core/tests/ucp-handoff-token.test.ts) cover changed bindings, tampering, expiry and invalid configuration.
