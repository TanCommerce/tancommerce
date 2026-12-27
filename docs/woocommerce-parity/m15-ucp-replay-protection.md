# UCP request replay protection

The [UCP 2026-04-08 REST binding](https://ucp.dev/2026-04-08/specification/checkout-rest/) describes idempotency for state-changing requests. The [WooCommerce 11.4.1 comparison](https://developer.woocommerce.com/docs/apis/store-api/ucp) includes catalog, cart and checkout. Reference reviewed 2026-12-28.

`executeUcpMutation` supplies a private durable reservation and response replay primitive in `tancommerce`. It requires the CMS checkout storage adapter with collection locking. The host authenticates and authorizes the platform and shopper before calling it, supplies a stable store and principal scope and the exact request path and bytes, and maps the result to its HTTP response. Do not use a client-supplied identity as the principal. The callback must return JSON that is safe to retain privately.

The local [integration tests](../../packages/core/tests/ucp-replay.test.ts) exercise exact replay, changed requests, independent scopes, concurrent and interrupted execution, invalid input and responses, and public read denial against the CMS storage fixture. A callback failure or a failure to persist its result leaves the reservation pending. The host must investigate the underlying operation before any recovery. Repeating an uncertain money movement is unsafe.

Records have no automatic expiration. This preserves the minimum replay window and requires a host retention and privacy policy. There is no automated recovery or purge. The primitive does not implement HTTP transport, discovery, signature verification, consent, session authorization, checkout completion, or provider reconciliation. Those gates and released-host verification remain open. Do not advertise UCP support on the strength of these tests.
