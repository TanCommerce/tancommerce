# Hosted Checkout and Payment Confirmation

## Start or resume checkout

| CMS operation                  | Method | Input            | Result                                                      |
| ------------------------------ | ------ | ---------------- | ----------------------------------------------------------- |
| `tancommerceStartCheckout`     | POST   | `{ checkoutId }` | `{ checkoutId, url }` for the active Stripe session         |
| `tancommerceGetCheckoutStatus` | GET    | `{ checkoutId }` | `{ checkoutId, paymentStatus, fulfillmentStatus, orderId }` |

The start operation is owner-only. It requires a confirmed attempt with an active hold and uses its
stored `quote.payableAmount` and `quote.currency`. Use the stored provider idempotency key to create
or recover the same Stripe Checkout Session after a lost response. The server persists the expected
Stripe account and key before calling Stripe. Record the returned Session ID before returning its URL.
Place the internal checkout attempt ID in Stripe Session metadata as a correlation hint. The
recorded Session ID remains authoritative for settlement. A merchandise-only attempt created before
the payable contract keeps its stock hold until normal expiry. It cannot start payment without a
new payable review and confirmation.

Pass trusted `successUrl` and `cancelUrl` values in the plugin's server-side `stripeCheckout` options
and set `STRIPE_SECRET_KEY` in the server environment. The operation adds `checkoutId` to the
configured URLs. Use HTTPS, or a loopback HTTP URL with a Stripe test key. Stripe collects the
shopper's email on its hosted page.

The initial review hold lasts 15 minutes. Starting Stripe extends that same hold under the stock
locks to 45 minutes from first initiation and gives the Session the same expiration. Stripe
requires a minimum Session lifetime of 30 minutes. The store commits the hold, account, mode,
expiry, return URLs, and idempotency key before requesting a Session. A retry sends the same
parameters if the Session reference is missing, or retrieves the recorded Session. It cannot
extend the deadline again or replace an expired Session. Stripe receives the accepted amount as
one order-total line, with promotion codes, automatic tax, and Adaptive Pricing disabled.
[Stripe Session creation](https://docs.stripe.com/api/checkout/sessions/create) · [Stripe idempotent requests](https://docs.stripe.com/api/idempotent_requests)

The status operation is private and non-cacheable. It authorizes the owning shopper or authorized
CMS staff and reads the persisted payment and order. Before an order exists, `orderId` and
`fulfillmentStatus` are `null`. Restrict any future order mutation to explicit trusted checkout
operations. Anonymous callers and other shoppers cannot save, publish, delete, or read an order
through generic CMS operations. The browser's Stripe return is a status lookup. Recovered guest
access uses the separate [guest order read contract](./guest-order-recovery.md).

## Explicit shopper cancellation (FR-006, FR-010)

| Planned CMS operation       | Method | Input            | Result                                                                       |
| --------------------------- | ------ | ---------------- | ---------------------------------------------------------------------------- |
| `tancommerceCancelCheckout` | POST   | `{ checkoutId }` | `{ checkoutId, outcome }` with `cancelled`, `pending`, or `payment_detected` |

The owning shopper uses the explicit cancel action against a checkout with a recorded Stripe
Session. TanCommerce reads the Session from its stored Stripe account and mode and asks Stripe
to expire it if open. A timeout or concurrent completion triggers verification of the canonical
Session. An attempt whose Session reference is still missing keeps its hold and reports
`pending`. Returning from Stripe or reading status preserves the hold.

- **Cancelled** requires matching terminal unpaid Stripe evidence and no linked payment that can
  still succeed. In a stock transaction, recheck the attempt, record the reason, and release
  its hold once. A repeated request returns the recorded disposition. An already expired unpaid
  Session can satisfy the same cancellation request without a second release.
- **Pending** indicates Stripe or the store cannot conclusively establish the unpaid terminal
  outcome. The hold follows the existing expiry. The shopper can retry or check the current status.
- **Payment detected** preserves the paid outcome or keeps it pending verification through the
  canonical settlement path. Cancellation never marks a checkout paid from a redirect. A completed
  Stripe Session with a delayed payment still processing remains pending.

[Stripe Session expiration](https://docs.stripe.com/api/checkout/sessions/expire)

## Verified Stripe outcomes

Verify the signature on the raw request body. Match the trusted Stripe account, Checkout Session
ID, integer `amount_total`, and normalized currency to the confirmed checkout. For a paid outcome,
retrieve the paid Session and its linked PaymentIntent from the same Stripe account. The intent
must be `succeeded` and its `amount_received` and currency must match the accepted amount and
currency. Missing evidence stays retryable. A definitive mismatch is recorded as ignored, and
both outcomes are logged with the checkout and provider references for staff reconciliation.

| Outcome              | Provider evidence                                                                                               | Checkout effect                                                                                                                          |
| -------------------- | --------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Paid                 | Matching `checkout.session.completed` or `checkout.session.async_payment_succeeded` with `payment_status: paid` | Record payment. Settle the order and stock exactly once, or record a fulfillment exception if stock is unavailable after the hold ended. |
| Pending or retryable | Unpaid `checkout.session.completed` awaiting a delayed method or an individual `payment_intent.payment_failed`  | Keep the attempt unsettled and apply the normal hold expiry. A failed card attempt can still be retried in an open session.              |
| Definitive decline   | Matching `checkout.session.async_payment_failed` for an unpaid delayed payment                                  | Mark the attempt failed, release an unused hold, and leave on-hand stock unchanged. Create no paid or fulfillable order.                 |
| Expiry               | Matching `checkout.session.expired` for an unpaid Session                                                       | Mark the unpaid attempt expired and release an unused hold.                                                                              |

A verified paid state cannot be downgraded by a later failure or expiry event. A matching verified
payment received after a hold was released must still be recorded. Settle it only if stock can be
allocated atomically. Otherwise persist a paid order with a fulfillment exception for resolution.

## Notification intake and replay

The core intake is `handleStripeCheckoutWebhook(request)`. Hosts forward the original POST
request and set `STRIPE_WEBHOOK_SECRET` alongside the platform API key. The intake records
verified platform Checkout events in the private `payment_confirmation` collection. Unknown
attempts and irrelevant events return `204`.

1. The notification handler validates the signature before storing the event. A recognized verified
   Checkout event is stored idempotently by Stripe account and event ID. A known attempt with no
   recorded Session ID leaves the event in `awaiting_session` and returns `503` so Stripe can retry.
   The metadata hint may locate the attempt. Settlement requires a match against the stored Session.
2. After saving the Session ID, session startup asks the notification processor to recheck waiting
   events for that attempt. A subsequent Stripe delivery uses the same processor. If startup stops
   before that recheck, the earlier `503` leaves provider redelivery available. A failed or interrupted
   attempt to process a verified event returns `503` and retains the durable state for retry.
3. Return `2xx` once an event is processed or confirmed irrelevant, including a verified mismatch or
   an already processed delivery. Return `400` for an invalid signature without recording an event.
   Settlement records effects against the checkout attempt. Different Stripe events for the same
   payment cannot create a second order or decrement stock again.

With the Session ID saved, settlement locks the attempt and all affected variants. It commits
the stock changes, private order, completed effects, and event state in one PostgreSQL transaction.
An interrupted write leaves the event retryable. A variant's pending CMS draft also leaves
the event pending until the draft is resolved. If stock cannot cover every item while honoring
other active holds, the paid order records a fulfillment exception and inventory is left intact.

## Staff recovery (FR-004, FR-008, FR-009)

| Planned CMS operation                 | Method | Input                                                         | Result                                                                              |
| ------------------------------------- | ------ | ------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `tancommerceListCheckoutRecovery`     | GET    | `{ kind, cursor? }`, where kind is `payment` or `fulfillment` | Paginated private projection of retry targets, status and reconciliation references |
| `tancommerceRetryPaymentConfirmation` | POST   | `{ confirmationId }`                                          | `{ confirmationId, processingState }` using the receipt's existing states           |
| `tancommerceRetryFulfillment`         | POST   | `{ orderId }`                                                 | `{ orderId, fulfillmentStatus }` using `ready` or `exception`                       |

Use the authenticated CMS actor and a common server-side staff authorization check before reading
or retrying these targets. CMS admins have retry access by default. Other staff need an explicit
host grant for the applicable CMS scope. A shopper session or authorization to read checkout
status does not confer operational access. Audit the retry actor, target and outcome.

The list response contains `items` and a nullable `nextCursor`. Each payment item contains
`confirmationId`, `checkoutId`, `processingState`, `outcome`, `stripeAccountId`,
`stripeEventId`, nullable `stripeSessionId`, and nullable `stripePaymentIntentId`. It also contains
nullable `diagnosticCode`, with values `missing_evidence` and `payment_mismatch`, plus the
confirmed amount and currency and nullable observed amount and currency. Each
fulfillment item contains `orderId`, `checkoutId`, `paymentStatus`, `fulfillmentStatus`,
`stripePaymentIntentId`, amount, and currency. IDs are the stored references for the target.
The list includes no other fields. In particular, it excludes customer email, shopper identity,
raw Stripe events, credentials, and recovery tokens. Audit entries record the authenticated
staff actor ID, action, target type and ID, outcome, and timestamp. They exclude those private
values and the request body. Both the list and audit trail remain private to authorized staff.

Payment retry loads the existing verified `payment_confirmation` by its opaque ID. It uses the
same recheck, Stripe account and mode, capture validation, and transactional effects as webhook
redelivery. A receipt awaiting its Session reference can still report `awaiting_session`.
Unavailable evidence leaves a retryable state. Processed receipts return their recorded
state, and ignored receipts retain their definitive mismatch disposition.

Fulfillment retry loads the paid order with its immutable lines and verifies the reservation and
stock state under the same variant locks used by settlement. It checks every line after accounting
for other active holds, then applies all decrements with the same order's transition to `ready`.
An insufficient-stock retry returns `exception` with no inventory changes. An already ready order
returns `ready` with no second deduction or payment action.

See [Stripe Checkout payment events](https://docs.stripe.com/payments/existing-customers?platform=web&ui=stripe-hosted),
[PaymentIntent states](https://docs.stripe.com/payments/paymentintents/lifecycle), and
[Stripe webhook delivery behavior](https://docs.stripe.com/webhooks#event-delivery-behaviors).
