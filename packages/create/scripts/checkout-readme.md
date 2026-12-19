# TanCommerce checkout starter

This is a single-tenant TanStack Start storefront using the `tancommerce` version recorded in `package.json`. If you selected a local core tarball, keep that file available for future installs. This alpha supports platform-owned Stripe checkout; marketplace functionality is not included.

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

The setup script builds the TanStack CMS revision specified by the installed core package. The first development start seeds four demo products into a new local database; existing databases are left alone. The local demo uses PGlite and mock staff authentication. Configure real staff authentication and a transaction-capable PostgreSQL store for a hosted app; preserve the host's shopper identity and routes. PGlite development results alone do not establish production storage readiness.

Set `TANCOMMERCE_SITE_ORIGIN` to the actual storefront origin, and use separate stable random values of at least 32 characters for `TANCOMMERCE_SHOPPER_SECRET` and `TANCOMMERCE_RECOVERY_KEY`. Set `STRIPE_SECRET_KEY` to a Stripe test-mode key and `STRIPE_WEBHOOK_SECRET` to the signing secret for the same account's endpoint at `/api/stripe/webhook`. Subscribe to `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, and `checkout.session.expired`. Keep these values server-side and out of CMS documents.

Guest recovery and customer order note notifications require a server-side mail adapter. Pass one as `mailAdapter` to `createStorefrontCms` in `src/cms.server.ts`, importing it from a server-only module. Without an adapter, customer notes return an explicit unsupported response and are not saved. A configured adapter must accept the order's saved customer email. The admin reports when a note and notification event are queued, not when the provider delivers the email. CMS retries failed events up to 10 attempts before dead-lettering them. The adapter receives a stable idempotency key, but duplicate messages are possible if the adapter ignores it and a worker crashes after provider acceptance. Hosts using manual CMS event dispatch must run the dispatcher and monitor dead letters. Verify real TLS and email delivery separately; the repository's captured-mail smoke uses a simulated origin and adapter.

### Merchant inventory alerts

CMS staff can enable store-wide low-stock and out-of-stock threshold emails at `/admin/stock-alerts`. Both are disabled by default. Merchant backorder emails are enabled by default but require up to ten staff-configured private recipient addresses. Product and variant editors can enable a low-stock amount override. The effective low-stock amount is the variant override, then the product override, then the store setting. A threshold alert is queued only when an active, inventory-tracked variant crosses its effective threshold. Merchant and shopper backorder notices are queued from persisted orders only when the consumed checkout policy permits the recorded backordered quantity. Shopper email is sent only for the `notify` policy with a valid saved checkout email. It lists the product and quantity and provides no estimated dispatch date. `allow`, missing email, and untracked manual `on_backorder` stock do not send a shopper notice. For tracked variants, quantities at or below the store-wide out-of-stock threshold are unavailable in the catalog, cart, and checkout, whether or not email alerts are enabled. Untracked variants continue to use their explicit stock status. Delivery requires the host mail adapter and active CMS event and scheduled-handler dispatch. The durable queues retry failures up to ten times with a stable adapter key. A successful adapter return confirms adapter acceptance only. If a provider accepts a message before a worker fails, duplicates are possible when the adapter ignores the idempotency key. Host inbox delivery, host-administrator recipient discovery, and released-package behavior are not established.

The order admin includes separate internal and customer-visible note lists. Only a host-authorized staff user with `content.publish` can add either kind. The customer account screen shows only customer-visible notes for the current signed browser identity. Logged-in account profiles, cross-device access, and address management remain host or later milestone work. Workspace source also includes a private digital-download route. It requires a compatible TanCommerce core release and a CMS media adapter that keeps download assets private. The generated checkout starter is pinned to the coordinated core release, and its downloads are supported only after that release is available and verified.

Paid and zero-total single-store orders generate a plain-text confirmation after the saved order and consumed checkout reservation agree on status, amount, and currency. When host-authorized staff completes an eligible single-store order, a separate plain-text email reports its order number and completion status. Completion email handling requires `orderAdministration` configuration and does not include item lines or shipment tracking. Delivery requires the host mail adapter and active [TanStack CMS document-event dispatch](https://github.com/TanStack/cms/blob/41e86d5baadbfb75f15354a5ce45a790b9bb54e6/docs/architecture/events-and-hooks.md). CMS retries delivery failures up to ten attempts with a stable adapter idempotency key. Pending, unpaid, refunded, marketplace, or mismatched completion records and missing or invalid customer email are not sent. Adapter acceptance does not prove inbox delivery, and duplicate suppression depends on the adapter honoring its idempotency key. Refund, cancellation, account, password-reset, sender/reply-to settings, and email templates remain unimplemented.

CMS staff can set the positive whole-number stock hold duration at `/admin/stock-hold`. New confirmed unpaid checkouts use the configured duration, which defaults to 60 minutes. Existing holds retain their recorded expiry. Zero-minute or disabled stock holds are unsupported because TanCommerce must reserve managed inventory to prevent concurrent overselling. Stripe Checkout session expiry and other providers' payment windows are separate, and a verified late payment follows the checkout fulfillment-exception flow.

Build with `pnpm run build` and serve with `pnpm run start`. This candidate supports platform-owned Stripe checkout only. Marketplace seller isolation, allocations and payouts require separate implementation and verification.
