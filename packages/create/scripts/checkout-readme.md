# TanCommerce checkout candidate

This is a single-tenant TanStack Start storefront using the local `tancommerce` package artifact selected when it was generated. It is a development candidate, not a published checkout release or a multi-vendor implementation. The artifact path is recorded in `package.json`; keep the tarball available for future installs.

Use Node 22.18+, Git, npm and the pnpm version in `package.json`:

```bash
node scripts/prepare-cms.mjs
pnpm install
cp .env.example .env
# Fill in .env with your local origin and Stripe test credentials.
set -a
source .env
set +a
pnpm run dev
```

The setup script builds the TanStack CMS revision specified by the selected core artifact. The first development start seeds four demo products into a new local database; existing databases are left alone. The local demo uses PGlite and mock staff authentication. Configure real staff authentication and a transaction-capable PostgreSQL store for a hosted app; preserve the host's shopper identity and routes. PGlite development results alone do not establish production storage readiness.

Set `TANCOMMERCE_SITE_ORIGIN` to the actual storefront origin, and use separate stable random values of at least 32 characters for `TANCOMMERCE_SHOPPER_SECRET` and `TANCOMMERCE_RECOVERY_KEY`. Set `STRIPE_SECRET_KEY` to a Stripe test-mode key and `STRIPE_WEBHOOK_SECRET` to the signing secret for the same account's endpoint at `/api/stripe/webhook`. Subscribe to `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, and `checkout.session.expired`. Keep these values server-side and out of CMS documents.

Guest recovery requires an HTTPS canonical origin and a host-provided mail adapter registered with `setMailAdapter` during server initialization. It is unavailable until configured. Verify real TLS and email delivery separately; the repository's captured-mail smoke uses a simulated origin and adapter.

Build with `pnpm run build` and serve with `pnpm run start`. This candidate supports platform-owned Stripe checkout only. Marketplace seller isolation, allocations and payouts require separate implementation and verification.
