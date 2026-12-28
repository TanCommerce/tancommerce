# UCP checkout handoff sessions

The [UCP 2026-04-08 cart conversion rules](https://ucp.dev/2026-04-08/specification/cart/#cart-to-checkout-conversion) require reuse of an existing incomplete checkout for a cart. The [WooCommerce UCP guide](https://developer.woocommerce.com/docs/apis/store-api/ucp) describes payment on the store. Reference reviewed 2026-12-28.

The private CMS session helpers create or reuse a single active handoff per bound cart, retain the original item selections without trusting prices, and support owner-scoped lookup and cancellation. Expired sessions cannot be read or canceled through these helpers. A later create replaces the expired active session. No payment, order or inventory reservation occurs.

The host must bind the store, cart name and owner to an authenticated session and ensure cart names cannot collide across stores. It supplies expiry policy and pricing configuration. At handoff, the host must reprice and revalidate the saved selections, checkout eligibility and inventory in its normal checkout flow. Session items are not a payable quote.

[CMS integration tests](../../packages/core/tests/ucp-checkout-session.test.ts) cover reuse, isolation, private access, cancellation, expiry and preservation of the original selection. HTTP transport, provider authentication, deployed concurrency and released-host verification remain open.
