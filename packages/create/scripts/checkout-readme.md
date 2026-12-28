# TanCommerce checkout starter

This is a single-tenant TanStack Start storefront using the `tancommerce` version recorded in `package.json`. If you selected a local core tarball, keep that file available for future installs. The generated store starts with platform-owned Stripe checkout. Marketplace features require host configuration.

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

The setup script builds the TanStack CMS revision specified by the installed core package. The first development start seeds four demo products into a new local database; existing databases are left alone. Use `pnpm run dev:empty` to start without sample products. The local demo uses PGlite and mock staff authentication. Configure real staff authentication and a transaction-capable PostgreSQL store for a hosted app; preserve the host's shopper identity and routes. PGlite development results alone do not establish production storage readiness.

Set `TANCOMMERCE_SITE_ORIGIN` to the actual storefront origin, and use separate stable random values of at least 32 characters for `TANCOMMERCE_SHOPPER_SECRET` and `TANCOMMERCE_RECOVERY_KEY`. Set `STRIPE_SECRET_KEY` to a Stripe test-mode key and `STRIPE_WEBHOOK_SECRET` to the signing secret for the same account's endpoint at `/api/stripe/webhook`. Subscribe to `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, and `checkout.session.expired`. Keep these values server-side and out of CMS documents.

Guest recovery and customer order note notifications require a server-side mail adapter. Pass one as `mailAdapter` to `createStorefrontCms` in `src/cms.server.ts`, importing it from a server-only module. Without an adapter, customer notes return an explicit unsupported response and are not saved. A configured adapter must accept the order's saved customer email. The admin reports when a note and notification event are queued, not when the provider delivers the email. CMS retries failed events up to 10 attempts before dead-lettering them. The adapter receives a stable idempotency key, but duplicate messages are possible if the adapter ignores it and a worker crashes after provider acceptance. Hosts using manual CMS event dispatch must run the dispatcher and monitor dead letters. Verify real TLS and email delivery separately; the repository's captured-mail smoke uses a simulated origin and adapter.

### Abandoned cart reminders

With a core version that supports abandoned-cart recovery, checkout offers the reminder by default when an HTTPS storefront origin and a server-side mail adapter are configured. Set `TANCOMMERCE_ABANDONED_CART=false` to disable the feature for the store. Shoppers explicitly request the reminder and can turn it off at checkout or from the email. Schedule `pnpm run cart:send-reminders` in the generated checkout project after configuring its server mail adapter. Hosts with their own scheduler can call `sendAbandonedCartReminders("tancommerce", { origin })` inside the configured CMS runtime. The default delay is four hours and links expire seven days after the send is claimed. Core hosts can use the `abandonedCart` plugin option and pass the same options to the scheduler. Run it periodically, monitor its `sent` and `failed` counts, and keep the recovery routes on the same origin. The storefront CMS dispatcher handles its shared event outbox independently of the reminder command.

Checkout offers a one-time email reminder for the current cart. Cart changes require a new opt-in. Opting out invalidates the link, and a completed checkout suppresses a reminder or restore. The email link requires a confirmation click. Recovery reloads current prices and stock and leaves a separate, nonempty cart intact. The claim is durable and sends with an uncertain outcome are left claimed to prevent duplicate email.

### Stripe subscriptions

Pass a server-only `stripeBilling` option to `createStorefrontCms` to enable `/account/subscription`. Configure the Stripe `secretKey`, a dedicated Billing `webhookSecret`, one recurring `priceId`, a `planLabel`, and a `resolveCustomer(owner)` callback. The callback returns the authenticated account's Stripe `customerId` and verified billing `email`. Configure an HTTPS origin, host shopper identity, and an idempotent mail adapter. To show a sign-in link to signed-out shoppers, supply `signInUrl(returnTo)` and preserve the provided local return path through the host sign-in flow. Hosts with an account recovery flow can also set `accountRecoveryUrl(returnTo)`. The storefront links to that flow and preserves the subscription selection through the supplied local return path. The shopper signs in with the recovered account before opening Stripe Billing Portal.

Set optional `trialDays` to a whole number from 1 to 730 to offer a trial. Stripe Checkout collects a payment method at signup and schedules the first recurring charge for the end of the trial. Omit `trialDays` for immediate billing. The host controls who can start a signup through `resolveCustomer`.

Send Stripe subscription lifecycle events, `invoice.payment_failed`, `invoice.paid`, `refund.created`, `refund.updated`, and `refund.failed` to `/api/stripe/billing` for the same account and mode. Signup and billing state are stored in private CMS records, and dunning links to the hosted Stripe invoice. Stripe controls payment retry scheduling. Set `portalConfigurationId` to a Stripe Customer Portal configuration in the same account and mode with payment method updates, invoice history, and subscription cancellation enabled. Signed-in shoppers mapped to a Stripe Customer then see **Manage billing on Stripe**. Stripe applies the cancellation timing configured in the portal and sends the resulting subscription update to the billing webhook.

If a mail adapter is configured, the verified first Stripe invoice sends a signup confirmation, including a zero-amount trial invoice. Paid renewal invoices send a renewal confirmation. The mail adapter must honor the provided invoice-based idempotency keys to suppress duplicates on Stripe webhook retries. Stripe-managed invoice emails can be configured separately.

CMS staff can open **Recurring revenue** to see gross monthly recurring revenue by currency for active, account-bound Stripe storefront subscriptions. The report uses fixed licensed prices, including subscriptions scheduled to cancel while they remain active. It excludes trials, paused collections, metered, cross-currency, and other unsupported prices. It uses list prices without adjusting for discounts, credits, or separate taxes. Daily and weekly prices use 365 and 52 periods a year. The report scans up to 1,000 active subscriptions in the Stripe account and reports unavailability if the scan cannot finish.

Set `allowSelfServicePause: true` in the server-only Stripe billing configuration to let shoppers pause payment collection for active subscriptions they own, then resume from the subscription page. Stripe voids new invoices while paused and keeps the original billing schedule. Existing invoices and access to goods or services are unaffected by this billing operation. The storefront leaves Stripe Dashboard pauses and scheduled cancellations under merchant control.

Configure `planChanges` as a list of Stripe price IDs and shopper-facing labels to allow subscription plan changes. Shoppers can switch active single-item subscriptions to a fixed price in the same currency and billing interval. The amount shown is the recurring plan price. By default Stripe applies the new price to later invoices without prorating the current period. The host can set `planChangeProration` to `create_prorations` for a later invoice or `always_invoice` for immediate invoicing. If Stripe cannot collect an immediate payment, the plan change fails. The subscription keeps its renewal date.

### Marketplace seller order notices

For marketplace seller order notices, set `marketplaceSellerOrderEmail.resolveRecipient` in the server configuration. Resolve the seller's current authorized email using the supplied marketplace, seller, order, and CMS transaction. Return null to skip that seller. The mail adapter must honor idempotency keys so retries after partial delivery do not send duplicate notices. The email includes only that seller's allocated line references and quantities. Sellers sign in for order details.

Set `allowImmediateCancellation: true` to offer immediate Stripe cancellation as a separate confirmed action. It ends the subscription without creating a final invoice, proration, or refund. Stripe can stop automatic collection on finalized invoices for the Stripe customer, so enable this only when that behavior fits your billing policy.

### Stripe marketplace seller activation email

Set `marketplaceOnboarding.activationEmail` with the marketplace ID and a resolver for the seller's current verified email and host subject. TanCommerce sends the notice after a verified Stripe transfer capability becomes active. The resolver can return null to skip the seller. Configure a mail adapter that honors idempotency keys so repeated delivery produces one notice for the same seller association.

### Paystack and Flutterwave subscriptions

A checkout storefront can display and manage an existing provider subscription from `/account/subscription`. Pass `providerSubscriptions` to `createStorefrontCms` and configure an HTTPS site origin and authenticated shopper identities. Each enabled provider takes a `client` and a `resolveBinding(owner)` function that returns the shopper's verified billing record. Use the optional `signInUrl(returnTo)` callback to link the host sign-in flow.

- **Paystack** uses `createPaystackSubscriptionClient` from `@tancommerce/paystack`. Resolve the existing subscription, customer and plan codes. The storefront redirects the shopper to Paystack's hosted management page for payment method updates or cancellation.
- **Flutterwave** uses `createFlutterwaveV3PlanSubscriptionClient` from `@tancommerce/flutterwave`. Resolve the existing subscription ID, customer ID, plan ID and verified billing email. The storefront displays provider status and asks for confirmation before cancelling. Configure a separate v3 secret for Payment Plans.

The host retains ownership of provider enrollment and the bindings for existing subscriptions.

### Carrier shipping

With a core version that exports `tancommerce/shipping-providers`, pass the composed carrier resolver to `createStorefrontCms` as `resolveCheckoutAdjustments`, and configure `orderShipping` for authorized staff to book and refresh tracking from the paid order. Configure private shipping zones and method IDs in the CMS. The host must supply validated addresses, recipient contact details, package rules and provider credentials. Verify both providers with sandbox accounts before enabling the services on a hosted storefront.

### Merchant inventory alerts

CMS staff can enable store-wide low-stock and out-of-stock threshold emails at `/admin/stock-alerts`. Both are disabled by default. Merchant backorder emails are enabled by default but require up to ten staff-configured private recipient addresses. Product and variant editors can enable a low-stock amount override. The effective low-stock amount is the variant override, then the product override, then the store setting. A threshold alert is queued only when an active, inventory-tracked variant crosses its effective threshold. Merchant and shopper backorder notices are queued from persisted orders only when the consumed checkout policy permits the recorded backordered quantity. Shopper email is sent only for the `notify` policy with a valid saved checkout email. It lists the product and quantity and provides no estimated dispatch date. `allow`, missing email, and untracked manual `on_backorder` stock do not send a shopper notice. For tracked variants, quantities at or below the store-wide out-of-stock threshold are unavailable in the catalog, cart, and checkout, whether or not email alerts are enabled. Untracked variants continue to use their explicit stock status. Delivery requires the host mail adapter and active CMS event and scheduled-handler dispatch. The durable queues retry failures up to ten times with a stable adapter key. A successful adapter return confirms adapter acceptance only. If a provider accepts a message before a worker fails, duplicates are possible when the adapter ignores the idempotency key. Host inbox delivery, host-administrator recipient discovery, and released-package behavior are not established.

The order admin includes separate internal and customer-visible note lists. Only a host-authorized staff user with `content.publish` can add either kind. The customer account screen shows only customer-visible notes for the current signed browser identity. Logged-in account profiles, cross-device access, and address management remain host or later milestone work. Authorized staff can upload private download files from the CMS product and variant editors. Uploads use the host's CMS media adapter and fail closed when it would expose a public URL. The generated checkout app is pinned to the coordinated TanCommerce core release, and private downloads are supported only after that release is available and verified. Large-file streaming and marketplace downloads remain unsupported.

Staff with `content.read` can open **Downloads report** at `/admin/download-report`. It groups recorded private-file authorizations by the configured store time zone and lists paginated events. Repeated authorizations are counted separately. An event is committed after the host resolves the private asset and the grant use is consumed, but it cannot confirm that the browser received a complete response. Staff can export the complete selected date range to CSV with explicit date and time-zone metadata, up to 5,000 recorded events per request. Larger ranges must be narrowed. Staff can search by a case-insensitive product-title substring, filter by an exact internal order ID, and sort by date or current product title in either direction. Product-title and order-ID filters use AND matching. The order ID is TanCommerce's internal ID and is not guaranteed to match a WooCommerce displayed order number. These operations read current titles for products referenced by the selected store's events and require product collection read access. Renamed products use their current title, and deleted products do not match the search. Product-title sorting places events without a current title after titled products and uses normalized application string comparison, so database locale collation can differ. Product IDs link to the product sales report with an exact ID filter, including when titles collide. Order IDs link to the existing order detail route. Both links retain the date range and use the CMS admin base path. Private file names remain plain text because private bytes require the existing grant-bound route. The report includes a daily authorization chart and date-total table. Quiet dates show zero. The chart covers at most 366 dates at once, with a message to narrow longer ranges. Asynchronous emailed exports, historical backfill, customer and IP filters, WooCommerce order-number equivalence, and configurable All/Any filter conditions are not included.

Paid and zero-total single-store orders generate a plain-text and HTML confirmation after the saved order and consumed checkout reservation agree on status, amount, and currency. When host-authorized staff completes an eligible single-store order, a separate plain-text and HTML email reports its order number and completion status. Completion email handling requires `orderAdministration` configuration and does not include item lines or shipment tracking. Delivery requires the host mail adapter and active [TanStack CMS document-event dispatch](https://github.com/TanStack/cms/blob/41e86d5baadbfb75f15354a5ce45a790b9bb54e6/docs/architecture/events-and-hooks.md). CMS retries delivery failures up to ten attempts with a stable adapter idempotency key. Pending, unpaid, refunded, marketplace, or mismatched completion records and missing or invalid customer email are not sent. Adapter acceptance does not prove inbox delivery, and duplicate suppression depends on the adapter honoring its idempotency key. When a single-store refund is recorded, CMS dispatch sends a plain-text and HTML notice to the saved customer address. Each refund has its own stable idempotency key. Pending provider refunds and edits to previously recorded entries do not trigger a new notice. Cancellation, account, password-reset, sender/reply-to settings, and configurable email templates remain unimplemented.

CMS staff can set the positive whole-number stock hold duration at `/admin/stock-hold`. New confirmed unpaid checkouts use the configured duration, which defaults to 60 minutes. Existing holds retain their recorded expiry. Zero-minute or disabled stock holds are unsupported because TanCommerce must reserve managed inventory to prevent concurrent overselling. Stripe Checkout session expiry and other providers' payment windows are separate, and a verified late payment follows the checkout fulfillment-exception flow.

Build with `pnpm run build` and serve with `pnpm run start`. This candidate supports platform-owned Stripe checkout only. Marketplace seller isolation, allocations and payouts require separate implementation and verification.

## Marketplace seller applications

Configure `marketplaceSellerApplications` in `createStorefrontCms` to enable `/seller/apply`
for verified seller accounts and `/admin/seller-applications` for authorized marketplace
staff. Applicants submit their seller name and description, then return to see the
decision. Staff can filter and page through pending, approved, and declined applications.

The host resolves the seller identity and email and grants staff review access. Set
`marketplaceOnboarding.requireApprovedSellerApplication` when a seller must be approved
before provider onboarding.
