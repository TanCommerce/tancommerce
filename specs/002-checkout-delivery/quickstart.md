# Validation Guide: Fresh Storefront Checkout Delivery

This guide describes the required evidence; commands for the candidate workflow will be finalized as that workflow is implemented.

1. Build and pack the current core and generator into isolated temporary artifacts. Record package name, version and artifact identity; do not publish.
2. Generate a fresh project outside the monorepo and install that exact core artifact with no workspace links. Prepare its pinned CMS packages independently and configure isolated transaction-capable storage, shopper secret, webhook signing secret and a capture mail adapter.
3. Seed a published product; exercise cart, server review, confirmation, reservation and hosted checkout through actual generated routes. Repeat with changed prices and two shoppers competing for one unit.
4. Verify anonymous and other-shopper access denial, permitted staff access and generic CMS `get` and `list` through enabled surfaces. Deliver valid, duplicate, concurrent, interrupted and invalid provider events; verify one intended effect, retry convergence and the late-payment stock exception.
5. Capture and redeem a guest recovery link; verify its paid-order scope, concurrent single use, expiry, non-enumerating requests and delivery failures. Run a separate real Stripe test-mode flow when credentials are configured and report any unverified outcomes.
6. Exercise an existing host without changing its existing identity, routes, data or migrations. Run `vp run ready`, the relevant PGlite and disposable PostgreSQL concurrency/recovery suites, and the separate published-alpha catalog smoke. Record unavailable prerequisites explicitly.

On 2026-12-11, `vp run --filter @tancommerce/create smoke --candidate` passed against a fresh generated candidate: cart creation, server pricing, changed-price rejection, two shoppers competing for one unit and session reuse. Its isolated Stripe fixture checked the 2,900-cent server-reviewed total; it did not contact Stripe. A separate published-alpha catalog smoke also passed.

The candidate smoke also verifies two isolated shopper carts, anonymous denial, generic CMS `get`/`list` privacy and denied writes against known private cart and order fixtures, permitted admin order access and denied editor recovery access. It verifies checkout-status ownership while payment is pending.

The candidate smoke additionally uses simulated Stripe evidence to reject an invalid signature, keep an interrupted settlement retryable, converge simultaneous redeliveries and replay, decrement stock once, and deny another shopper and an anonymous caller access to the paid status. A separate `--late-payment` run lowers stock after reservation, then verifies the paid fulfillment exception and its visibility to staff. Both cases passed with a clean CMS preparation and again with `--reuse-cms` at the pinned revision. These fixture results do not establish real Stripe behavior.

The `--candidate --guest-recovery --reuse-cms` run passed with a test-only mail adapter, a simulated HTTPS canonical origin and an adjustable test clock. It verified uniform requests, failed delivery and retry, the verified recipient, concurrent single-use redemption, order scope, expired grant and expired link. Requests used local HTTP with the synthetic canonical origin; this is not evidence of a real TLS connection or external email delivery. Ordinary candidate smoke separately verified the production build and startup without that test host.
