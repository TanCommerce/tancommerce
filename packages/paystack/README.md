# `@tancommerce/paystack`

Paystack `PaymentProvider` for `tancommerce`.

## Install

```sh
pnpm add tancommerce@latest @tancommerce/paystack@latest
```

With npm, run:

```sh
npm install tancommerce@latest @tancommerce/paystack@latest
```

These packages can be installed from npm while `@tanstack/cms-core` remains unpublished. TanCommerce declares that package as an optional peer for dependency resolution. The CMS host still needs the compatible `@tanstack/cms-core@0.1.0` runtime before it imports or configures TanCommerce. Follow the [core installation guide](https://github.com/TanCommerce/tancommerce/blob/main/docs/core-usage-reference.md#add-tancommerce-to-an-existing-cms-app) to prepare the matching CMS source revision. The `latest` tag selects stable 0.x releases.

```ts
import "@tancommerce/paystack"; // registers on import (server runtime)
```

## Capabilities and verification

**Status:** Webhook signature verification, an opt-in scoped hosted-payment provider, payment
verification, and low-level refund clients are implemented. The default provider remains disabled.
Marketplace checkout requires explicit account-specific split configuration. Core provides durable
event recovery and a gated marketplace refund worker adapter, while the host must authorize and
mount webhook routes, schedule recovery, and provide seller identity and recovery handling. A
signature alone does not establish payment, and fixture tests do not establish any account's split
or refund eligibility.

## Configure hosted checkout

`createPaystackHostedProvider` constructs a scoped hosted provider and matching payment verifier
for the core `providerCheckout` option. Without its `marketplace` option, it supports only a
single-merchant checkout. With that option, it also advertises Paystack's payment-time split path
for the configured account and platform-funded provider fees; fulfillment-time routing, other fee
bearers and unverified currencies fail capability negotiation. The host must establish which credentials belong
to the configured Paystack integration and environment, confirm each selected currency is
supported on that actual account, and supply `assertAccount` that checks the credential-to-account
binding from trusted server evidence before every initiation and verification. A static `true`
or an account ID supplied by a shopper is not evidence. Configure only currencies that have been
verified for that account. For marketplace checkout, configure the bundle's `marketplace` with
the currencies and maximum seller subaccounts independently verified for that account, and set
`providerCheckout.marketplace.resolveSellerSubjects` to a trusted resolver that locks seller
identity data during its transaction. The provider advertises only those marketplace currencies
for checkout when this option is enabled. It does not advertise refund capability. The built-in
default remains disabled. Tests use fixtures and do not establish any real account's capabilities.
Configure webhook intake, recovery and rate limits separately as described in core.
The bundle's `inspectSellerCapability` can be supplied to core's trusted server-side
`refreshPaystackMarketplaceSellerCapability` worker after seller-bound onboarding. It checks the
configured integration, mode, currency and subaccount state, and returns no bank details. It does
not prove that the subaccount belongs to the seller; the onboarding verifier must establish that
separately.
The hosted-provider bundle also exposes an account-bound, read-only `checkConnection()` method for
the core `providerConnectionChecks` staff operation.

## Webhooks and recovery

Configure a scoped instance with `createPaystackPaymentProvider(scope, options)`. Select
`scheme: "current"` for `Paystack-Signature` and supply the active `whsec_` signing
secret to verification. During rotation, configure `previousSigningSecrets` on the
server. Select `scheme: "legacy"` only for accounts still using `X-Paystack-Signature`;
pass the original request headers to verification so it rejects legacy verification
whenever a `Paystack-Signature` header is present. Do not serialize secrets into CMS
data or browser code. The host must mount the provider webhook handler and schedule and
monitor its recovery worker; event intake alone is not sufficient to acknowledge a webhook.
Mount `handleProviderPaymentWebhook` on the host's server route with the scoped provider and
original request bytes, and schedule `recoverProviderPaymentEvents` for each scope. Keep test and
live integrations, API credentials and webhook secrets isolated; the provider package does not
mount routes or install workers.

## Low-level hosted client and split routing

`createPaystackHostedClient` is a server-only building block, not a complete checkout
workflow. Its caller must persist an initiation intent and stable reference before
calling Paystack, reconcile unknown results without automatically retrying, and apply
verified payment effects atomically. The host must bind the configured account to its
credentials; the API response does not independently prove the host's account label.
Its read-only `checkConnection()` probe uses Paystack's [integration payment-session timeout
endpoint](https://paystack.com/docs/v2/api/integration) to fetch the current timeout
and returns only `{ status: "authenticated" }`. Expose it only behind host staff authorization;
it checks credential access, not account ownership, currency, split permissions or seller proof.
The probe never changes the Paystack integration settings.
Payment and refund readback preserve transaction IDs through the unsigned 64-bit range using the
original JSON number text. The runtime must expose JSON number source text for exact money checks;
otherwise those checks remain unresolved. Responses with fractional or unsafe integer amounts
are rejected.
The low-level client can construct a dynamic flat split for payment-time routing with the
platform bearing provider fees. Before initializing, it fetches each nonzero-share subaccount
and checks its integration ID, environment, currency, active state and Paystack's
`is_verified` payout-account flag. An active but unverified subaccount is reported separately and
cannot receive a marketplace split until it is verified. Paystack documents that a first payout to
a new or updated unverified subaccount can be delayed indefinitely; see its
[subaccount verification guidance](https://support.paystack.com/en/articles/2125314). Configure `scope.account`
with the Paystack integration ID for this check. Its caller must independently verify the frozen
allocation, seller-to-subaccount ownership and account split eligibility and limits. It rejects
unsupported routing, fee bearers, duplicate destinations and totals that do not reconcile.
Marketplace capability must only be configured after those account-specific checks have been
verified against the actual Paystack account. The client does not implement a separate
cancellation redirect.

## Status and delivery handling

Paystack's [verification guide](https://paystack.com/docs/payments/verify-payments/) documents
`success`, `failed`, `abandoned`, `ongoing`, `pending`, `processing`, `queued` and `reversed`;
the [transaction-status guide](https://paystack.com/docs/v2/gh/payments/concepts/transaction-statuses)
also documents `timeout`. Only a server-verified `success` with the expected reference,
account/environment, amount and currency can settle. `ongoing`, `pending`, `processing` and
`queued` stay pending; `failed`, `abandoned` and `timeout` do not fulfill, but a new attempt requires
the core's verified retry rules. `reversed` requires reconciliation and may represent a refund or
chargeback. A webhook is emitted for successful transactions only, so absence of an event does not
establish failure.

Paystack's [webhook guide](https://paystack.com/docs/payments/webhooks/) requires a `200` response;
it documents a 30-second per-attempt timeout, retries every three minutes for the first four live
tries followed by hourly retries for up to 72 hours, and hourly test retries for 10 hours. Persist
the verified event durably before acknowledging, then process effects idempotently. The exact
signature scheme and secret rotation remain configuration-specific as described above.

`verifyPaystackSplitEvent` verifies the configured webhook signature and compares a success
event's documented split formula and actual seller shares with a trusted expected allocation.
It returns only the payment ID and platform fee/net amounts. The caller must independently
verify the payment and bind the signing secret to the configured account and environment. This
helper does not persist the event, settle an order, prove payout, or enable marketplace checkout.
The scoped webhook verifier also extracts a minimal split-evidence projection from authenticated
success events. Core stores that projection with the event and, for an existing Paystack marketplace
attempt, checks it against the frozen routing and an independent payment verification before
settlement. Missing or inconsistent evidence leaves the payment unresolved. This settlement
boundary does not establish seller payout.

## Refunds

`createPaystackRefundClient` submits one explicitly sized refund and can inspect the same
reference after an uncertain response. Configure the numeric Paystack integration ID as
`scope.account`, and bind the credentials and original transaction to that account on the server.
The caller must authorize staff, reserve the amount and selected allocations durably, preserve
the original scope and request key, and reconcile an unknown result before any further action.
`referenceFor` derives the provider-compatible reference from that scope and request key; persist
the reference with the intent before dispatch. Lookup requires exactly one matching provider
record and checks integration, environment, transaction ID, amount and currency. The result is a
provider status observation, not proof of customer receipt or seller recovery. The low-level
client does not itself connect the reservation ledger, update refund state or retry a submission.

After confirming split-refund funding and eligibility on the actual account, a host may configure
`createPaystackMarketplaceRefundAdapter` with `verifiedSplitRefunds: true` and schedule core's
`recoverPaystackMarketplaceRefunds`. The worker processes previously authorized reservations,
verifies the original account-bound payment, records a stable refund reference before submission,
and reconciles uncertain results without resubmitting. Seller recovery remains a manual review
item. The flag records the host's verified prerequisite; fixture tests do not establish it, and
real-provider split-refund behavior remains unverified here.

## Disputes

`createPaystackDisputeClient` provides a read-only dispute observation for a known dispute and
previously verified payment. The host must independently bind its credentials to the configured
merchant account and environment through `assertAccount`; a static approval is not proof of
ownership. The client checks the dispute ID, environment and original transaction ID, reference,
amount and currency, and returns only the documented supported status. Unknown statuses and
ambiguous account or transaction details remain unresolved. It does not resolve disputes or prove
seller recovery. Signed dispute deliveries with the expected transaction
correlation can be retained in the private provider-event queue. The host can use
`processPaystackMarketplaceDisputeEvent` with an account-bound reader to verify and record an
observation; staff with whole-order marketplace recovery permission can read or list it. Core can
queue an initial staff alert and a 24-hour escalation through a host-provided notification channel,
with retry, stable idempotency and staff acknowledgement. Without a configured channel, the alert
worker returns a warning and sends nothing. Seller recovery remains unimplemented. Provider event
shapes and account behavior still need sandbox confirmation.

### Subscription management

Use `createPaystackSubscriptionClient` on the server to read a Paystack subscription or generate its hosted payment-method and cancellation link. Pass the subscription, customer and plan codes from a verified billing record for the authenticated shopper. Treat the returned URL as a private, short-lived credential. Paystack handles the hosted management experience. This client leaves subscription enrollment, invoice persistence, and dunning to the host integration.
