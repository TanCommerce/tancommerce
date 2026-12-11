# Checkout Delivery Contract

The generated app composes the core definition and runtime, shopper identity, checkout routes and a raw-body Stripe webhook using CMS public interfaces. Commerce operations remain defined once and obey the authorization and transport contract in [checkout reliability](../../001-checkout-reliability/contracts/).

The artifact workflow must identify its core package and install it without a workspace dependency. A local packed candidate must also provide the exact CMS preparation inputs needed by the generated project. Secrets stay in server configuration. Missing required settings fail with actionable messages.

Validation must distinguish deterministic provider simulation, real Stripe test-mode events, captured recovery mail and a published package. A successful local candidate test does not publish a package or establish marketplace, multi-tenant or production readiness.
