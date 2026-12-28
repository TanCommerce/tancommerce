# UCP store handoff integration evidence

The [local CMS integration test](../../packages/core/tests/ucp-handoff-integration.test.ts) composes private checkout-session creation, owner-bound encrypted tokens, host-side reconstruction from saved selections, fresh pricing, and the UCP buyer-review response. It also checks foreign-owner denial and cancellation before subsequent session lookup.

The source cart changes after session creation. The reconstructed checkout retains the original item selection and is priced again from the catalog. The test uses the local CMS fixture and a simulated host. It does not establish public HTTP conformance, profile discovery, signature verification, consent, a deployed host, or completed payment. The host must authorize and validate the session again when redeeming the token.

The comparison remains [WooCommerce 11.4.1 UCP](https://developer.woocommerce.com/docs/apis/store-api/ucp) and [UCP 2026-04-08](https://ucp.dev/2026-04-08/specification/overview/). Store payment is the supported handoff path.
