# Order webhooks

WooCommerce reference [Webhooks](https://woocommerce.com/document/webhooks/) and the [v3 webhook API](https://developer.woocommerce.com/docs/apis/rest-api/v3/webhooks/) cover configurable delivery for store events, delivery status and topic management. This slice provides opt-in order creation and update notifications through TanStack CMS's durable event handlers. It does not implement the WooCommerce webhook administration interface or its full event and payload catalog.

## Ownership and configuration

Pass `orderWebhooks` to `tancommerce` with the checkout and cart owner resolver configured. The host supplies `resolveSubscriptions`, `send`, and `recordAttempt`. The resolver must authorize the order for the requested store and return only that store's active subscriptions. Return an empty list for unsubscribed events. Store secrets in the host's secret store and keep them out of CMS documents and logs.

The host transport must POST the exact body and headers over TLS, enforce public-network DNS and IP checks at connection time, prohibit redirects, and apply timeouts. URL validation in TanCommerce is an initial check and cannot protect against DNS rebinding. The host must persist attempt records and monitor CMS handler failures and dead letters.

Node hosts can use the optional `createOrderWebhookTransport()` export as the
`send` callback. It resolves all DNS answers, rejects nonpublic addresses,
connects to the selected validated address with the original TLS server name,
and returns redirect responses without following them. Its default timeout is
10 seconds and `timeoutMs` must remain below the five-minute delivery lease.
Network egress policy and deployed-host verification remain host responsibilities.

The body contains the event ID, topic, occurrence time, and order ID. It omits customer details and financial data. Verify the signature using TanStack CMS's `verifyWebhookSignature` with the body and the `x-tancommerce-webhook-timestamp` and `x-tancommerce-webhook-signature` headers. Receivers should deduplicate using `x-tancommerce-webhook-delivery`. Delivery is at least once. The delivery ID remains stable for the same store, event, and subscription.

The private `order_webhook_delivery` collection checkpoints each subscription independently in writable, atomic CMS Postgres storage. A successful delivery is skipped on retry. A failed receiver does not prevent other receivers from being attempted. A pending audit write is retried before another send. `recordAttempt` receives an `attempt` number and must deduplicate by delivery ID and attempt. The callback can be repeated if a worker stops after recording and before acknowledging it.

Workers claim a delivery under a transactional lock. A claim expires after five minutes, and a stale worker cannot overwrite its replacement. Configure the host transport timeout below that lease duration. A crash after the receiver accepts a request and before the checkpoint is saved can still cause a duplicate. The resolver is consulted again on retry, so revoked subscriptions are not sent further events. Hosts must preserve audit records and monitor exhausted CMS retries and unresolved checkpoints.

## Acceptance and limits

Local tests cover signatures, minimal payloads, stable delivery IDs, missing or published orders, unsafe URLs, duplicate subscriptions, transport errors, non-success responses, audit recovery, independent receiver retries, concurrent claims and expired leases. The host must separately verify tenant isolation, DNS and redirect restrictions, secret handling, durable delivery and dead-letter replay against its deployed CMS and transport. No external delivery or full WooCommerce webhook parity is claimed.
