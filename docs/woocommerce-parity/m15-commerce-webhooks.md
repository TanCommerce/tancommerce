# Product, coupon and customer webhooks

The [WooCommerce webhook guide](https://woocommerce.com/document/webhooks/)
and [v3 API](https://developer.woocommerce.com/docs/apis/rest-api/v3/webhooks/)
describe resource lifecycle topics. The 11.4.1 comparison here covers product,
coupon and optional private customer record creation, updates and deletion. Action topics and WooCommerce payload compatibility remain open. For opt-in
subscription management, see [managed webhooks](./m15-managed-webhooks.md).

Enable `commerceWebhooks` with the checkout-enabled TanCommerce definition and
`resolveCartOwner`. The host supplies `resolveSubscriptions`, `send` and
`recordAttempt`. The resolver receives the store, CMS event ID, resource ID
and topic. It must verify that the event and resource belong to the store
and return only currently authorized subscriptions. For deleted resources,
use a trusted event or tombstone record to establish ownership. Return an empty
list when no subscription is authorized. Never infer ownership from an ID alone.

To enable customer events, create the definition with
`createTancommerceDefinition({ cart: true, customers: true })` and set
`commerceWebhooks.customerEvents` to `true`. This registers the private CMS
customer collection. It does not create host login accounts or establish
shopper ownership. The host must map its identities separately and authorize
each customer event and receiver. Customer records must remain unpublished.

The signed body contains the event ID, topic, occurrence time and resource ID.
It excludes product content, coupon codes, billing emails and secrets. A
receiver can verify the signature with the same CMS verification helper used
for [order webhooks](./m15-order-webhooks.md) and deduplicate by delivery ID.
The optional Node transport exported as `createOrderWebhookTransport` also
accepts these signed requests.

Each subscription uses a private, independently checkpointed delivery.
Successful deliveries are skipped on retry. Failed attempts and audit
acknowledgements follow the same recovery and lease rules as order webhooks.
The host must deduplicate audit writes by delivery ID and attempt number,
monitor exhausted CMS handlers, and verify its network policy and receiver.

The [CMS integration tests](../../packages/core/tests/commerce-webhooks.test.ts)
exercise the nine lifecycle events, deletion, signatures, redaction, retry,
private customer access, explicit opt-in, store authorization and mismatched event rejection. External receiver and
released-host verification remain open.
