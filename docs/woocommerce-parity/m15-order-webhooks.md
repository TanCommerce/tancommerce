# Order webhooks

WooCommerce reference [Webhooks](https://woocommerce.com/document/webhooks/) covers configurable delivery for store events. This slice provides opt-in order creation and update notifications through TanStack CMS's durable event handlers. It does not implement the WooCommerce webhook administration interface or its full event and payload catalog.

## Ownership and configuration

Pass `orderWebhooks` to `tancommerce` with the checkout and cart owner resolver configured. The host supplies `resolveSubscriptions`, `send`, and `recordAttempt`. The resolver must authorize the order for the requested store and return only that store's active subscriptions. Return an empty list for unsubscribed events. Store secrets in the host's secret store and keep them out of CMS documents and logs.

The host transport must POST the exact body and headers over TLS, enforce public-network DNS and IP checks at connection time, prohibit redirects, and apply timeouts. URL validation in TanCommerce is an initial check and cannot protect against DNS rebinding. The host must persist attempt records and monitor CMS handler failures and dead letters.

The body contains the event ID, topic, occurrence time, and order ID. It omits customer details and financial data. Verify the signature using TanStack CMS's `verifyWebhookSignature` with the body and the `x-tancommerce-webhook-timestamp` and `x-tancommerce-webhook-signature` headers. Receivers should deduplicate using `x-tancommerce-webhook-delivery`. Delivery is at least once. A failed attempt or audit write causes the CMS handler to retry, including any earlier successful subscriptions. The delivery ID remains stable for the same store, event, and subscription.

## Acceptance and limits

Local tests cover signatures, minimal payloads, stable delivery IDs, missing or published orders, unsafe URLs, duplicate subscriptions, transport errors, non-success responses, and audit failures. The host must separately verify tenant isolation, DNS and redirect restrictions, secret handling, durable delivery and dead-letter replay against its deployed CMS and transport. No external delivery or full WooCommerce webhook parity is claimed.
