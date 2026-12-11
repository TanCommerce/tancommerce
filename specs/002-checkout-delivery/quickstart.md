# Validation Guide: Fresh Storefront Checkout Delivery

Use the [checkout candidate instructions](../../packages/create/README.md#checkout-candidate) to build and identify an artifact and generate an independent project. These checks do not publish a package.

1. Build and pack the current core and generator into isolated temporary artifacts. Record package name, version and artifact identity; do not publish.
2. Generate a fresh project outside the monorepo and install that exact core artifact with no workspace links. Prepare its pinned CMS packages independently and configure isolated transaction-capable storage, shopper secret, webhook signing secret and a capture mail adapter.
3. Seed a published product; exercise cart, server review, confirmation, reservation and hosted checkout through actual generated routes. Repeat with changed prices and two shoppers competing for one unit.
4. Verify anonymous and other-shopper access denial, permitted staff access and generic CMS `get` and `list` through enabled surfaces. Deliver valid, duplicate, concurrent, interrupted and invalid provider events; verify one intended effect, retry convergence and the late-payment stock exception.
5. Capture and redeem a guest recovery link; verify its paid-order scope, concurrent single use, expiry, non-enumerating requests and delivery failures. Run a separate real Stripe test-mode flow when credentials are configured and report any unverified outcomes.
6. Exercise an existing host without changing its existing identity, routes, data or migrations. Run `vp run ready`, the relevant PGlite and disposable PostgreSQL concurrency/recovery suites, and the separate published-alpha catalog smoke. Record unavailable prerequisites explicitly.

From the workspace, after building core and the create package, run:

```bash
vp run --filter @tancommerce/create smoke
vp run --filter @tancommerce/create smoke --candidate
vp run --filter @tancommerce/create smoke --candidate --late-payment
vp run --filter @tancommerce/create smoke --candidate --guest-recovery
vp run --filter @tancommerce/create smoke --candidate --missing-config
vp run --filter @tancommerce/create smoke --candidate --transport-parity
```

For iterative debugging, `--reuse-cms` copies already prepared packages after checking their pinned revision. Omit it for clean-preparation evidence. The guest-recovery case uses a synthetic canonical HTTPS origin, a captured-mail adapter and an adjustable clock; it does not test TLS or a real mail provider.

On 2026-12-11, `vp run --filter @tancommerce/create smoke --candidate` passed against a fresh generated candidate: cart creation, server pricing, changed-price rejection, two shoppers competing for one unit and session reuse. Its isolated Stripe fixture checked the 2,900-cent server-reviewed total; it did not contact Stripe. A separate published-alpha catalog smoke also passed.

The candidate smoke also verifies two isolated shopper carts, anonymous denial, generic CMS `get`/`list` privacy and denied writes against known private cart and order fixtures, permitted admin order access and denied editor recovery access. It verifies checkout-status ownership while payment is pending.

The candidate smoke additionally uses simulated Stripe evidence to reject an invalid signature, keep an interrupted settlement retryable, converge simultaneous redeliveries and replay, decrement stock once, and deny another shopper and an anonymous caller access to the paid status. A separate `--late-payment` run lowers stock after reservation, then verifies the paid fulfillment exception and its visibility to staff. Both cases passed with a clean CMS preparation and again with `--reuse-cms` at the pinned revision. These fixture results do not establish real Stripe behavior.

The `--candidate --guest-recovery --reuse-cms` run passed with a test-only mail adapter, a simulated HTTPS canonical origin and an adjustable test clock. It verified uniform requests, failed delivery and retry, the verified recipient, concurrent single-use redemption, order scope, expired grant and expired link. Requests used local HTTP with the synthetic canonical origin; this is not evidence of a real TLS connection or external email delivery. Ordinary candidate smoke separately verified the production build and startup without that test host.

On 11 December 2026, a fresh generated candidate using independently prepared CMS packages was exercised against a Stripe test-mode account and Stripe CLI webhook forwarding. A USD 24.00 hosted card checkout settled through the real forwarded webhook; the owning shopper's persisted status showed `paid` and fulfillment `ready`. A second checkout with Stripe's insufficient-funds test card was declined: Stripe reported an open, unpaid Session and a PaymentIntent requiring a payment method, while TanCommerce reported `pending`. The unpaid test checkout was explicitly canceled afterward. No live funds were moved. Real email delivery and an actual HTTPS guest-recovery round trip were not part of this Stripe test.

T014 verification used a representative existing host over local HTTP with its own shopper and staff sessions, route, data and migration history; those remained intact when the CMS plugin was composed. The packaged definition loaded with server and payment imports blocked. Missing or unsuitable storage failed before checkout writes, denied staff saw no recovery controls, and a production-built generated app returned an actionable error when the shopper secret was absent. In this test environment, Nitro could close its listener while a PGlite handle kept the Node process alive; the smoke harness bounds cleanup of its own process. Graceful production shutdown is not established by this check.

T016 compared the pinned typed CMS client with the generated storefront's actual client over local HTTP for cart reads and writes, invalid input, anonymous authorization and denied staff recovery. The core transport suite also verified registered-operation types and parity across checkout and recovery operations. The generated test installs the client from the locally prepared CMS package because that pinned client was not available from the public registry.

T017 verification on 11 December 2026 used an independent clean archive of commit `89b6b4c7ffeb8e26be2e05318e0b6492f5f3053a`, because unrelated edits were active in the shared checkout. With Node 22 and freshly prepared pinned CMS packages, `vp run ready` passed builds, formatting, lint, types and all tests, including 62 core tests on PGlite. The full core suite also passed against a newly initialized disposable PostgreSQL 17 database: 16 test files and 62 tests, including checkout concurrency, payment and recovery. Clean candidate checkout and separate published-alpha catalog smokes both passed. The PostgreSQL server and its data were isolated to this verification.

T018 rechecked the constitution and FR-001–FR-010 and SC-001–SC-006 against the plan, completed tasks and evidence above. The audit found that the core host tested a stale failure after payment, but the generated-app smoke did not; the smoke now sends that signed out-of-order failure and checks that paid status and the final stock effect remain unchanged. The candidate run passed with `--reuse-cms`; the reused CMS build emitted missing source-map warnings without failing the run. No production readiness, edge deployment, marketplace or multi-tenant claim follows from these checks. Real external mail delivery, an HTTPS recovery round trip and graceful production shutdown remain unverified as described above.

No package was published during this work. On 11 December 2026 the npm registry reported `tancommerce@0.1.0-alpha.0` and returned 404 for `@tancommerce/create`; the candidate generator and checkout artifact remain local until a separate release is authorized.
