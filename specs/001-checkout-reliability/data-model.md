# Checkout Data Model

## Private cart

| Field           | Meaning                                                                  |
| --------------- | ------------------------------------------------------------------------ |
| CMS document ID | Hash of the plugin name and stable identity supplied by the host         |
| `published`     | Always false. The committed document is available to trusted server code |
| `items`         | Array of distinct variant lines, empty after the last line is removed    |
| `_revision`     | CMS revision used for compare-and-set updates                            |

Each line records the variant and parent product IDs, a positive integer quantity, a unit amount
in minor units, and the currency. A nonempty cart has one currency, derived from the first line.
The cart stores no customer email, session token, or raw shopper identity.

## Merchandise quote

| Field          | Meaning                                                                                                    |
| -------------- | ---------------------------------------------------------------------------------------------------------- |
| `version`      | Opaque identifier derived from the plugin, shopper identity, cart revision, and current priced lines       |
| `currency`     | Currency shared by all current catalog lines                                                               |
| `items`        | Variant, parent product, quantity, current unit amount, and line subtotal                                  |
| `subtotal`     | Sum of line subtotals in integer minor units                                                               |
| `priceChanges` | Previous cart unit amount and currency alongside the corresponding current values for each changed variant |

The quote is derived on read. The cart snapshot records the amounts shown when adding or updating
items.

## Payable review

The [checkout quote contract](./contracts/checkout-quote.md) extends the merchandise quote before
confirmation. The accepted snapshot is immutable once the checkout attempt exists.

| Field           | Meaning                                                                                                                                   |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `version`       | Opaque identifier bound to the plugin, owner, cart revision, currency, priced lines, and every adjustment and the payable amount          |
| `adjustments`   | Required `shipping`, `discount`, and `tax` as nonnegative integer minor units in the review currency. An unconfigured adjustment is zero. |
| `payableAmount` | Positive safe integer in minor units for hosted checkout, equal to merchandise subtotal plus shipping and tax minus discount              |

## Checkout attempt and stock hold

The `checkout_attempt` CMS document is unpublished. It holds all reserved quantities for a single
confirmation, so the accepted quote and the complete hold commit together.

| Field                  | Meaning                                                                                                                                  |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| CMS document ID        | Hash of the cart key and the shopper's confirmation request UUID                                                                         |
| `cartKey`              | Derived private cart ID used to find the shopper's active hold                                                                           |
| `shopperKind`          | Guest or account holder, established by the host's verified shopper session at confirmation.                                             |
| `quote`                | Immutable accepted payable review, including currency, priced lines, quantities, adjustments, and payable amount                         |
| `variantIds`           | IDs used to find holds that compete for the same variants                                                                                |
| `expiresAt`            | Absolute expiry in milliseconds since the Unix epoch                                                                                     |
| `published`            | Always false                                                                                                                             |
| `stripeAccountId`      | Expected platform Stripe account. Set once before creating the Session.                                                                  |
| `stripeIdempotencyKey` | Stable per-attempt Session creation key. Set once before any provider request.                                                           |
| `stripeSessionId`      | Absent until the provider Session has been recorded. Immutable once set.                                                                 |
| `stripeSessionOptions` | Stored Stripe mode and return URLs. The hold's `expiresAt` also provides the Session expiry, so creation retries use identical inputs.   |
| `paymentStatus`        | `pending`, `failed`, `expired`, or `paid`. A verified paid state cannot regress.                                                         |
| `reservationState`     | `held`, `released`, or `consumed`. Only an unexpired `held` reservation reduces available stock.                                         |
| `releaseReason`        | Terminal hold disposition when released, such as verified Stripe expiry, definitive failure, shopper cancellation, or unavailable stock. |
| `completedEffects`     | Durable keys for the payment, order, reservation, and each inventory adjustment by variant. Record each key with its committed effect.   |

Available stock is the on-hand catalog inventory less quantities in unexpired `held` reservations.
A released or expired hold stops reducing availability and remains available for reconciliation.
Explicit cancellation records a shopper cancellation reason and the terminal unpaid Session reference
in the same transaction as releasing a held reservation. Keep the provider-derived `paymentStatus`
as `expired` for an expired Stripe Session. A paid attempt retains its verified payment state.

## Payment confirmation

| Field                   | Meaning                                                                                                                                     |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `published`             | Always false                                                                                                                                |
| `stripeAccountId`       | Verified Stripe account for this event. Together with `stripeEventId`, uniquely identifies a stored event.                                  |
| `stripeEventId`         | Verified Stripe event identifier. Unique within `stripeAccountId`.                                                                          |
| `checkoutAttemptId`     | Attempt reference from verified Session metadata. Use as a lookup hint until the Session ID matches.                                        |
| `stripeSessionId`       | Verified Checkout Session ID. Settlement requires the same recorded ID on the attempt.                                                      |
| `stripePaymentIntentId` | Verified PaymentIntent ID. Required for a paid outcome and nullable for a non-paid outcome.                                                 |
| `amount`                | Verified Session total in integer minor units. Must equal the attempt payable amount before settlement.                                     |
| `currency`              | Verified currency. Must equal the attempt currency before settlement.                                                                       |
| `outcome`               | `pending`, `paid`, `failed`, or `expired`, normalized by the [provider contract](./contracts/checkout-payment.md#verified-stripe-outcomes). |
| `processingState`       | `awaiting_session`, `pending`, `processed`, or `ignored`. A failed processing run leaves an event recoverable.                              |

Staff payment replay targets the existing verified event record. Its identity and received evidence
are immutable. Replay can advance the processing state through the same settlement path as webhook
redelivery. Store the staff actor, action, target, and outcome in the CMS audit trail.

## Order

| Field                   | Meaning                                                                                                                |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `published`             | Always false                                                                                                           |
| `checkoutAttemptId`     | Unique reference to the owning checkout attempt. Authorization derives from that attempt.                              |
| `stripePaymentIntentId` | Required verified reference for the paid order                                                                         |
| `amount`                | Confirmed payable amount in integer minor units                                                                        |
| `currency`              | Confirmed checkout currency                                                                                            |
| `items`                 | Immutable confirmed lines and quantities used for stock allocation and fulfillment retry.                              |
| `paymentStatus`         | `paid`. An unpaid checkout is represented by its attempt.                                                              |
| `fulfillmentStatus`     | `ready` when stock is allocated or `exception` when a late payment needs resolution                                    |
| `shopperKind`           | Guest or account holder copied from the accepted checkout. An absent value is ineligible for email recovery.           |
| `customerEmail`         | Private email recorded during verified Stripe Checkout and used as the recovery destination for eligible guest orders. |

An authorized fulfillment retry moves an `exception` to `ready` only when the entire order can
be allocated under the variant locks after subtracting other unexpired holds. The order ID,
confirmed price, and verified payment identity remain stable. Write the order transition,
inventory effects, and the corresponding attempt markers atomically. An insufficient-stock
retry leaves those records in their prior states.

## Guest order recovery

Recovery requests and credentials use unpublished, system-managed CMS records. Generic CMS
reads and writes are denied. The worker uses the CMS outbox and takes the email destination
from the eligible paid guest order.

### Recovery request

| Field            | Meaning                                                                              |
| ---------------- | ------------------------------------------------------------------------------------ |
| `orderReference` | Requested order reference, including references that do not match an eligible order. |
| `emailDigest`    | Keyed digest of the submitted normalized email.                                      |
| `createdAt`      | Request creation time.                                                               |
| `deliveryState`  | Current delivery state for the request.                                              |

The queued event carries only the request record reference. A verified stored checkout email,
explicit guest designation, and paid order are required before issuing a link.

### Recovery link

| Field              | Meaning                                                  |
| ------------------ | -------------------------------------------------------- |
| `tokenDigest`      | Digest of the link token.                                |
| `orderReference`   | Reference to the single eligible paid order.             |
| `requestReference` | Originating recovery request.                            |
| `expiresAt`        | Link expiry, 15 minutes after issuance.                  |
| `redeemedAt`       | Redemption timestamp, absent until the link is redeemed. |
| `revokedAt`        | Revocation timestamp, absent until the link is revoked.  |

The link moves from issued to redeemed once under a row lock. Expired and revoked links are terminal.

### Order read grant

| Field            | Meaning                                                     |
| ---------------- | ----------------------------------------------------------- |
| `tokenDigest`    | Digest of the grant token.                                  |
| `orderReference` | Reference to the single paid order authorized by the grant. |
| `issuedAt`       | Grant issuance time.                                        |
| `expiresAt`      | Grant expiry, 30 minutes after redemption.                  |

Commit the grant atomically with link redemption. It authorizes repeated reads from that browser
until expiry.

Use distinct random secrets for the email link and the order read grant. Keep plaintext tokens
in the delivery and redemption paths only. Audit recovery outcomes without exposing raw
credentials or recording a shopper's email in diagnostic logs.

## Follow-on seller allocation

The Connect and mixed-seller slices will store seller identity and connected account, commission,
proceeds, allocated adjustments, charge model, and transfer, refund, and reversal references.
Keep the original allocation available when seller settings change. The platform-only release has
no seller allocation record.
