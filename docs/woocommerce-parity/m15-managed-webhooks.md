# Managed webhook subscriptions

The [WooCommerce webhook guide](https://woocommerce.com/document/webhooks/)
and [v3 webhook API](https://developer.woocommerce.com/docs/apis/rest-api/v3/webhooks/)
describe merchant-managed subscriptions. TanCommerce provides opt-in CMS
operations for its supported lifecycle topics. The wire format is TanCommerce's
minimal signed event envelope. WooCommerce payloads, action topics and a native
administration screen remain outside this slice.

Use `managedWebhooks` with the checkout-enabled definition and
`resolveCartOwner`. This currently supports single-store checkout. Do not
configure `orderWebhooks` or `commerceWebhooks` at the same time. To enable
customer topics, also enable the private customer definition and set
`customerEvents: true`.

The host supplies the following adapters.

- `resolveSecret` resolves a provisioned vault reference, checking its store
  and subscription ownership. Supply a random signing secret of at least 32
  characters. The host manages provisioning and rotation. Never use a secret
  itself as a reference.
- `authorizeDelivery` verifies that the resource and event belong to the store
  and that the subscription is entitled to the topic. For deleted resources,
  use trusted tombstone or event ownership evidence. Return false when ownership
  cannot be established. Order events provide the order ID without an event ID.
- `send` must enforce public-network DNS resolution, TLS and no redirects.
  The exported `createOrderWebhookTransport` provides a restricted Node
  transport. URL validation at save time cannot replace DNS checks at send time.
- `recordAttempt` must durably deduplicate by delivery ID and attempt number.
  Monitor exhausted CMS event handlers and verify the receiving endpoint.

CMS staff with store settings access can call
`tancommerceGetWebhookSubscriptions` and
`tancommerceSaveWebhookSubscription`. Supply a UUID, public HTTPS URL,
supported topics, enabled state, the current numeric settings version, and a
provisioned `secretRef` for creation or rotation. Omit the reference to keep
the current secret. Disable a subscription to stop future deliveries. Stale
versions return a conflict. Responses omit secret references and secret values.
The private settings collection is not directly available to CMS clients.

The [integration test](../../packages/core/tests/managed-webhooks.test.ts)
covers staff access, invalid URLs, unavailable references, revision conflicts,
private storage, authorization, rotation and disabling. Existing
[delivery tests](../../packages/core/tests/commerce-webhooks.test.ts) cover
signatures and retry checkpoints. Independent host, external receiver and
released-artifact verification remain open. Marketplace administration and
WooCommerce-compatible payloads require separate contracts.
