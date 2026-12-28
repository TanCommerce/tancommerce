# `@tancommerce/flutterwave`

Flutterwave `PaymentProvider` for `tancommerce`.

## Install

```sh
pnpm add tancommerce@latest @tancommerce/flutterwave@latest
```

With npm, run:

```sh
npm install tancommerce@latest @tancommerce/flutterwave@latest
```

These packages can be installed from npm while `@tanstack/cms-core` remains unpublished. TanCommerce declares that package as an optional peer for dependency resolution. The CMS host still needs the compatible `@tanstack/cms-core@0.1.0` runtime before it imports or configures TanCommerce. Follow the [core installation guide](https://github.com/TanCommerce/tancommerce/blob/main/docs/core-usage-reference.md#add-tancommerce-to-an-existing-cms-app) to prepare the matching CMS source revision. The `latest` tag selects stable 0.x releases.

```ts
import "@tancommerce/flutterwave"; // registers on import (server runtime)
```

## Capabilities and verification

**Status:** The default registered provider advertises no payment capabilities. The opt-in
`createFlutterwaveHostedProvider` adds a v4 Orchestrator direct-order redirect for one merchant
account after the host supplies verified account, currency, payment-method, customer and payment
ownership checks. The host can separately opt into `createFlutterwaveMarketplaceTransferAdapter`,
which binds the low-level v4 payout client to core's durable fulfillment-time movement worker for
exactly two sellers. It is a separate payout from platform-held funds, never a checkout split.
`createFlutterwaveMarketplaceRefundAdapter` connects the low-level refund client to core's durable
marketplace refund worker after explicit same-account evidence. Keep both marketplace adapters
disabled until seller ownership, sender funding, payouts, refunds and recovery have been verified
against a v4 sandbox account. The host must mount the webhook handler and schedule and monitor
event recovery.

The local implementation is covered by 57 Flutterwave package tests and focused core movement,
event-recovery and webhook-intake tests. Main CI run [49777726825](https://github.com/TanCommerce/tancommerce/actions/runs/49777726825)
passed the complete `ready` gate. These tests use deterministic fixtures and do not establish
provider compatibility. The current versioned v4 API documentation has been
reviewed for OAuth, direct orders, charge verification, transfers, webhooks and refunds. As of
2026-12-27, only a v3 `FLUTTERWAVE_SECRET_KEY` is available in the local environment. No v4 OAuth
client ID and secret or Flutterwave v4 sandbox account is available, so no v4 request has been
made. Remaining provider acceptance is to verify the
account-bound redirect and charge readback, authentic signed delivery and recovery, same-account
seller ownership and sender funding, two exact fulfillment payouts with unknown-result
reconciliation, and refund recovery. Until that evidence is recorded, payment-time splits remain
unsupported and seller transfers stay disabled by default.

## Configure hosted checkout

To opt into the documented redirect flow, build and register a scoped instance on the server:

```ts fixture=hostFlutterwave
import { createFlutterwaveHostedProvider } from "@tancommerce/flutterwave";

const flutterwave = createFlutterwaveHostedProvider({
  scope: { marketplace: storeId, account: merchantId, environment: "test" },
  clientId: process.env.FLUTTERWAVE_CLIENT_ID!,
  clientSecret: process.env.FLUTTERWAVE_CLIENT_SECRET!,
  verifiedCurrencies: accountVerifiedCurrencies,
  verifiedPaymentMethods: accountVerifiedPaymentMethods,
  assertAccount: verifyCredentialAccountBinding,
  assertPaymentOwnership: verifyPersistedAttemptOwnership,
  prepareOrder: resolveTrustedCustomerAndPaymentMethod,
});
scopedPaymentRegistry.register(flutterwave.provider.scope, flutterwave.provider);
```

Replace every callback above with a host implementation backed by trusted account and checkout
records; never use an unconditional approval. Select `environment: "test"` only with test
credentials, and `"live"` only with live credentials. Keep `FLUTTERWAVE_CLIENT_ID`,
`FLUTTERWAVE_CLIENT_SECRET` and the webhook secret in the server secret store. The root import
registers only the capability-disabled default; it does not automatically configure an account.

A verified signature is not proof of payment. Independently read the charge and bind it to the
persisted server-owned attempt, merchant account and environment before applying financial effects.
Do not use a v3 hosted-checkout or split endpoint with this v4 adapter.

## Separate v4 transfers

`createFlutterwaveTransferClient` can submit one same-currency, no-FX transfer using a trusted
sender ID, provider recipient ID, exact minor-unit amount, unique reference and idempotency key. It
requires host callbacks that bind the OAuth credentials to the configured account and bind the
recipient to the verified seller. The host must persist the payout intent before calling
`submitOnce`; an unknown result must be reconciled with `inspectByReference` using the persisted
time window, and must never be automatically resubmitted. The readback is unresolved if the provider
returns duplicate, malformed, mismatched or incomplete transfer records.

TanCommerce core now has a durable fulfillment-time movement worker and seller-scoped status
projection. `createFlutterwaveMarketplaceTransferAdapter` connects the v4 verifier and transfer
client to that worker. The host must enable it explicitly with `marketplaceTransfers.verified`, a
verified sender ID, an account-bound `assertSellerRecipient` callback, and an
`assertSenderFunding` callback. The funding callback receives the scoped account, sender ID and
exact same-currency amount immediately before a transfer request; it must confirm the sender is
bound to that account and the account can fund the payout. A `false` or thrown result prevents the
transfer request and returns `not_started`. It pays only the frozen two-seller allocation after
seller fulfillment, performs payment and seller-ownership readbacks, and never resends an unknown
transfer. This is a separate transfer from platform-held funds; it is not an atomic checkout split.
Refunds after a seller payout require staff review and acknowledged seller recovery exposure. These
host callbacks are required evidence seams, not proof by themselves. Do not enable the adapter
until the same v4 test account has verified OAuth access, sender funding, seller-owned recipient
mapping, payout and recovery behavior. See the
[v4 transfer](https://developer.flutterwave.com/v4/api/transfers/transfers_post),
[transfer list](https://developer.flutterwave.com/v4/api/transfers/transfers_list), and
[recipient](https://developer.flutterwave.com/v4/api/transfer-recipients/transfers_recipients_create)
references.

Flutterwave's v4 sandbox leaves transfers pending and sends no transfer webhook when
`X-Scenario-Key` is omitted. For test scope only, pass an explicit documented scenario such as
`marketplaceTransfers.sandboxScenarioKey: "scenario:successful"`. The client allowlists Flutterwave
v4 transfer scenarios, rejects the option for live scope, and sends it only on `POST /transfers`; it
does not affect transfer readback. Omitting the option preserves the provider's pending default.
Scenario simulation is sandbox evidence, not proof of live payout settlement. See Flutterwave's
[v4 transfer testing guide](https://developer.flutterwave.com/v4/docs/testing).

Run `recoverFlutterwaveMarketplaceOrders` from a trusted server scheduler for each configured
scope. Follow `nextCursor` until it is `null`, then start from the first page on the next cycle;
the recovery entry point only dispatches shares for paid Flutterwave orders whose frozen routing
matches that scope. It rechecks seller identity and fulfillment, and reconciles previously
submitted payouts by their persisted reference instead of resending an uncertain transfer.

`createFlutterwaveHostedProvider` is explicitly opt-in. Its `verifiedCurrencies` and
`verifiedPaymentMethods` must come from account-level verification; `prepareOrder` must return
provider-valid customer and payment-method data from trusted server-side state. The checkout must
carry accepted hosted requirements with the same currency, no marketplace routing, no unsupported
features and a method supported by that account. The adapter submits the frozen server amount and
idempotency reference to v4 `/orchestration/direct-orders`, and accepts only a matching response
whose next action is a Flutterwave HTTPS redirect. OTP, PIN, transfer-instruction and other action
types remain unresolved until their flows are implemented. Unknown initiation outcomes must be
reconciled using the original reference; do not create a new payment attempt.

## Status and delivery handling

The v4 direct-order envelope `success` or `failed` is an order-creation result, not a paid-order
signal. The returned order status can be `completed`, `pending`, `authorized`,
`partially-completed`, `voided` or `failed`; this adapter only creates a redirect checkout for
`pending` or `authorized`, and all other states remain unresolved. Its `next_action` may be a
redirect, an additional-fields request, PIN, requery, OTP,
payment instruction, capture, bank transfer or QR action. This adapter accepts only the documented
redirect branch; every other branch and malformed/uncertain response stays unresolved. After a
return or event, independently retrieve the charge: v4 documents `succeeded`, `pending`, `failed`
and `voided`. Only matching `succeeded` evidence may advance payment after account and attempt
ownership checks; pending stays pending, and failed/voided cannot fulfill. Reservation release and
terminal behavior still require real account evidence.

V4 refund retrieval documents `new`, `pending`, `requires_action`, `succeeded`, `completed`,
`failed` and `cancelled`. Keep the first three pending/reviewable; record the latter four as provider
observations and reconcile them against the original charge and reservation. Neither `succeeded`
nor `completed` proves that a bank delivered funds, and no state proves seller recovery. See the
[v4 charge](https://developer.flutterwave.com/v4/api/charges/charges_get),
[refund](https://developer.flutterwave.com/v4/api/refunds/refunds_get) and
[direct-order](https://developer.flutterwave.com/v4/api/orchestration/orchestration_direct_order_post)
references.

The v4 signature scheme is implemented over the raw request body, but authentic v4 delivery and
acknowledgement behavior have not been tested. A current generic Flutterwave webhook guide describes
a 60-second timeout and three 30-minute retries, while its sample signature uses the v3
`verif-hash` header. Do not treat those timings as established v4 retry guarantees. Durably record
the authenticated event before returning success, deduplicate it, and rely on reconciliation for
missed deliveries; keep the exact v4 acknowledgement deadline and retry schedule open until
account evidence confirms them.

## Payment verification

`createFlutterwavePaymentVerifier` combines the charge client's unique reference lookup and
independent readback with host-provided account and payment-ownership checks. The host must prove
that the credentials belong to the configured account and environment and that the returned charge
belongs to the persisted server-owned attempt; a shopper-supplied reference or a static approval is
not sufficient. Only a matching, unrefunded `succeeded` charge in an account-verified currency
returns verified payment evidence. The verifier is a building block for recovery and does not
enable hosted checkout or seller splits. Its behavior still needs real v4 account verification.

## Authentication

`createFlutterwaveTokenSource` obtains OAuth client-credentials tokens on the server, keeps a
separate in-memory cache per configured instance, and refreshes before expiry. Credentials and
tokens must stay out of CMS documents, browser bundles and logs. A token alone does not establish
which merchant account it belongs to or enable any payment capability. This follows the v4
[OAuth client-credentials flow](https://developer.flutterwave.com/v4/docs/authentication). Its read-only
`checkConnection()` probe obtains a token and returns only `{ status: "authenticated" }`; expose
it only behind host staff authorization. Successful authentication does not prove merchant
ownership, account eligibility or support for a payment method, split or refund.
The hosted-provider bundle exposes an account-bound, read-only `checkConnection()` method that can
be wired to the core `providerConnectionChecks` staff operation.

## Webhooks and recovery

For webhook intake, preserve the original request bytes and pass the `flutterwave-signature`
header and a server-held webhook secret to the scoped provider's `verifyWebhook` function. Do not
use the v3 `verif-hash` header. Route authenticated events through core's
`handleProviderPaymentWebhook`, which records provider events before returning success, and run
`recoverProviderPaymentEvents` for every configured scope on a trusted schedule. Keep failed or
unknown work retryable and monitor unresolved results. The provider package does not mount a host
route or install a scheduler.

## Refunds

`createFlutterwaveRefundClient` is a server-only building block. Before calling it, the host must
authorize and durably reserve the refund, bind credentials to the merchant, and preserve the
original request ID for reconciliation. It sends integer minor units as exact decimal JSON and
requires a runtime that exposes raw JSON number source text; otherwise it refuses to submit. The
request includes a SHA-256 marker in refund metadata. After a lost response, `inspectByRequest`
pages at most 30 pages (3,000 records) over a maximum 90-day persisted time window and requires exactly one result with that echoed
marker, charge, reason, exact amount and creation time. If metadata is absent, duplicated,
mismatched, malformed or outside the saved window, the result stays unresolved and the client does
not submit again. This is a fail-closed reconciliation strategy; provider metadata echo and list
consistency still need sandbox evidence. `inspect` retrieves a known refund ID. Provider statuses
are returned as observations, not proof of seller recovery. The hosted payment provider advertises
refund capability as disabled. A separate marketplace refund adapter is available to core's durable
dispatch worker, but it must remain disabled until the complete flow is verified against an actual
v4 account.

## Charge readback

`createFlutterwaveChargeClient` reads a known charge ID and compares its reference, exact decimal
amount, currency and documented status with server-owned expectations. It returns only an
observation. The documented response does not independently establish which merchant account or
environment owns the charge, so the host must bind its credentials and payment identity before
using the result. A successful observation alone must not settle an order. The client requires raw
JSON number source support and returns unresolved when the response or amount is ambiguous.
Its `findByReference` method can recover a known reference without a charge ID: it requires one
unambiguous list result and a matching independent charge retrieval. A missing result stays
unresolved and must not be used to justify another payment attempt. Account binding and actual
v4 sandbox verification are still required.

### Payment Plan subscription management

Use `createFlutterwaveV3PlanSubscriptionClient` for an existing Flutterwave Payment Plan subscription. The client reads status and verifies the subscription, plan and customer against the authenticated shopper's server-owned binding before requesting cancellation. It uses a separate v3 bearer secret. The v4 checkout adapter keeps its existing OAuth configuration. Enrollment, customer payment-method replacement, invoice history, and dunning remain separate integration work.
