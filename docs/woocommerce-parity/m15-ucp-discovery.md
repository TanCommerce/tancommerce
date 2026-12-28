# UCP discovery profile construction

The [WooCommerce UCP guide](https://developer.woocommerce.com/docs/apis/store-api/ucp) requires merchant consent and guest checkout for checkout routes. The [UCP 2026-04-08 profile specification](https://ucp.dev/2026-04-08/specification/overview/#business-profile) defines the discovery document. Reference reviewed 2026-12-28.

`buildUcpDiscoveryProfile` constructs a REST profile only after explicit host opt-in and merchant consent. The host supplies capabilities whose complete routes it has verified. Checkout is omitted when guest checkout is disabled. The helper restricts the endpoint to the configured HTTPS store origin and advertises no payment handlers.

The host owns the public `/.well-known/ucp` route, authentication, signing key publication and rotation, schema conformance, consent storage, and independent route verification. Configuration flags are host assertions and provide no proof of those controls. Do not publish a profile until the advertised routes and security controls pass host acceptance. The helper does not install routes or establish released-host conformance.

[Local tests](../../packages/core/tests/ucp-discovery.test.ts) cover opt-in, consent, guest checkout, explicit capability selection and unsafe endpoints.
