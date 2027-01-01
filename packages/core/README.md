# TanCommerce

Commerce for [TanStack CMS](https://github.com/TanStack/cms).

TanCommerce adds a product catalog, carts, inventory, orders, and server-side checkout to a TanStack CMS app. It is an independent project and does not use the WordPress runtime or theme system.

## Install

```bash
npm install tancommerce@latest
```

The package can be installed from npm without resolving TanStack CMS. Its `@tanstack/cms-core@0.1.0` peer is optional for package installation because that CMS package is not published to npm. The TanCommerce runtime still requires a compatible CMS core supplied by the host before importing `tancommerce` or `tancommerce/definition`. See the [existing-app installation guide](https://github.com/TanCommerce/tancommerce/blob/main/docs/core-usage-reference.md#add-tancommerce-to-an-existing-cms-app) to prepare it.

## Try it

Create a local catalog storefront with the published starter:

```bash
pnpm dlx @tancommerce/create@latest my-store
cd my-store
node scripts/prepare-cms.mjs
pnpm install
pnpm run dev
```

This creates a local demo with sample products, PGlite storage, and demo staff authentication. For a local single-merchant Stripe checkout example, add `--checkout` to the create command and follow the generated README. The example does not configure a marketplace or production payment account.

## Use in an existing CMS app

TanCommerce requires Node.js 22.18 or newer and a compatible TanStack CMS runtime. Its `@tanstack/cms-core@0.1.0` peer is optional to package managers, so the npm package and provider adapters can be installed before the CMS package is available. The host must provide the compatible CMS core before it imports the TanCommerce runtime. The CMS packages must use the source revision prepared for the selected TanCommerce release.

Follow the [existing-app installation and integration guide](https://github.com/TanCommerce/tancommerce/blob/main/docs/core-usage-reference.md#add-tancommerce-to-an-existing-cms-app) for the exact install command, CMS preparation, and definition/runtime registration.

## What it provides

- Published product and variant catalog APIs
- Server-owned cart, pricing, inventory reservation, and order operations
- Stripe-first single-merchant checkout
- Optional provider and quantity-rule packages under `@tancommerce/*`

The host app remains responsible for staff authentication, shopper identity, storage, routes, deployment, and secrets. Client-submitted prices are never authoritative. Provider and marketplace capabilities require the configuration and verification described in their package guides.

## Guides

- [Core usage and capability reference](https://github.com/TanCommerce/tancommerce/blob/main/docs/core-usage-reference.md)
- [Detailed commerce and checkout reference](https://github.com/TanCommerce/tancommerce/blob/main/docs/commerce-reference.md)
- [Create CLI guide](https://github.com/TanCommerce/tancommerce/blob/main/packages/create/README.md)
- [Starter guide](https://github.com/TanCommerce/tancommerce/blob/main/packages/starter/README.md)
- [Paystack guide](https://github.com/TanCommerce/tancommerce/blob/main/packages/paystack/README.md)
- [Flutterwave guide](https://github.com/TanCommerce/tancommerce/blob/main/packages/flutterwave/README.md)
- [Min/Max Quantities guide](https://github.com/TanCommerce/tancommerce/blob/main/packages/min-max-quantity/README.md)

TanCommerce is a pre-1.0 package. Use compatible stable 0.x releases and check each guide for its supported behavior and verification limits.

## Stripe subscription integration

Use `startStripeSubscription` from a server route after authorizing the shopper and looking up the Stripe customer and recurring Price in trusted store data. Pass the same request UUID when retrying the same checkout intent. Keep recurring purchases separate from one-time cart checkout.

Mount `handleStripeSubscriptionWebhook` on a dedicated Stripe Billing event destination for the same Stripe account and mode. Subscribe to subscription created, updated, deleted, paused and resumed events, plus `invoice.paid` and `invoice.payment_failed`. Use a current Stripe event destination and API version with subscription invoices exposed through `invoice.parent.subscription_details`.

The handler verifies the signed request and retrieves current Stripe records. Its required `reconcile` callback binds the subscription and recurring price to an authorized customer and persists the current snapshot idempotently. It receives the invoice when one triggered reconciliation. Return the billing email for a subscription the store owns, return null for an unrelated subscription, and throw for transient storage failures. Serialize updates or apply conditional writes in the host so overlapping deliveries cannot overwrite newer billing state.

For an owned subscription with an open failed invoice, the handler emails the Stripe-hosted invoice through the configured mail adapter. Use an adapter that honors the per-invoice idempotency key. Stripe controls automatic charge retries. A paid invoice suppresses a delayed failure notice when the handler reads back the current status.

The generated checkout storefront wires the single-plan flow through the optional `stripeBilling` configuration on `createStorefrontCms`. The host supplies a recurring Price and resolves an existing Stripe Customer plus a verified billing email for each authenticated shopper. TanCommerce persists the signup binding, subscription state and invoices as private CMS documents. The account page starts hosted Checkout and reads back the verified subscription state after return.

Stripe renewal reminders are opt-in through `createStorefrontStripeBilling({ subscriptionReminders })`. Configure lead days separately for `yearly`, `multi_month`, and `monthly_or_shorter`; yearly and multi-month plans may have a second, earlier lead time. A host scheduler must call `processDueRenewalReminders()` for the configured billing instance. The worker re-reads the subscription and upcoming invoice, verifies the customer, payment method and current renewal date, and sends through the injected mail adapter with a stable per-reminder key. Provide the store contact email and an HTTPS subscription-management URL; the host remains responsible for authenticated customer access and scheduling.

This runtime configuration is server-owned and is not a merchant-editable CMS settings screen. It currently sends routine Stripe renewal reminders only; it does not claim Subscriptions 9.6.0 trial-ending notices, price-increase notices, UK cooling-off notices, Paystack or Flutterwave reminders, or legal compliance.

Hosts can enable immediate cancellation in the staff Stripe subscription list with `stripeBilling.allowStaffImmediateCancellation`. This action requires publishing permission and ends an eligible subscription immediately without requesting a final invoice, proration, or refund. Stripe may stop automatic collection of the customer's finalized invoices. See [Stripe cancellation behavior](https://docs.stripe.com/api/subscriptions/cancel).

Set `portalConfigurationId` to enable Stripe-hosted payment method updates, invoice history, and cancellation for mapped customers. Plan changes, trials, and entitlement fulfillment remain separate work.

### Newsletter signup

Mount `createNewsletterSignupHandler` on an optional POST route and inject a newsletter
provider through `subscribe({ email })`. Supply the canonical storefront origin and a host
admission callback, such as a storefront rate limiter. The handler accepts JSON with
`email` and `consent: true`, or a native form with an email field and an unchecked
`consent` checkbox. Native forms can return to a fixed same-origin page for feedback
through the `newsletter` query parameter. Configure confirmation and unsubscribe with
the newsletter provider. The signup handler is independent of checkout email settings.

For a provider with a JSON subscription endpoint, use
`createNewsletterWebhookSubscriber({ endpoint, bearerToken })` as the `subscribe`
callback. Configure the HTTPS endpoint and credentials on the server.

GudLetter hosts can pass `createGudLetterNewsletterSubscriber({ mode: "subscriptions", publicationId, apiKey })`
as the `subscribe` callback. Use `mode: "contacts"` to post to a publication's contacts endpoint.
For a public GudLetter form, pass `{ mode: "form", formUrl }`. The adapter fetches the
form token, waits before submitting, and follows a single provider-requested retry.
Credentials and publication IDs belong in server configuration.

### Stripe Tax calculations

`calculateStripeTax` from `tancommerce/payment-provider` accepts server-priced,
already-discounted line amounts and optional shipping in currency minor units.
Provide the intended Stripe account and environment plus the billing or shipping
address used for tax. A successful result contains the calculation ID, tax,
total, taxability reasons, and expiry in Unix seconds. A zero-tax response with
`not_collecting` means Stripe found no applicable collection registration.

The helper calculates exclusive taxes. It does not enable automatic tax in hosted
checkout or record a tax transaction. A host using the result must keep it bound
to the confirmed quote and record the tax transaction after verified payment.

Hosts can call `recordStripeTaxTransaction` from `tancommerce/payment-provider`
after verifying payment. Supply the original calculation ID, confirmed tax,
verified paid amount, and a durable order reference. Persist the returned Stripe
transaction ID with the order. If a write returns `reconciliation_required`,
reconcile the returned reference before making changes to the calculation or
retrying with different parameters. This helper does not dispatch from checkout
on its own.

For a verified refund, `reverseStripeTaxTransaction` checks the original tax transaction,
paid Stripe PaymentIntent, and successful Stripe refund before creating a reversal.
Full refunds reverse the whole transaction. Amount-only partial refunds reverse the
gross refund amount, including tax. The host must persist the reversal ID with the
refund and use the returned reference to reconcile an uncertain write. The helper
does not dispatch automatically from checkout refunds.

For an item-specific partial reversal, provide `components.items` with each
purchased variant ID, gross refund amount, and its tax amount. An optional
`components.shipping` carries the gross shipping refund and its tax amount.
The helper matches variant IDs to references on the original Stripe Tax
transaction and reverses the selected components. An allocation that cannot
be matched returns `allocation_required`.
