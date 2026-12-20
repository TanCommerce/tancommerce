# M05 single-store Stripe refunds

## Scope and comparison

This increment adds an authorized partial or full Stripe refund operation for an already-paid
single-store order. It is a bounded step toward the refund lifecycle in WooCommerce 11.3.2,
compared with the tagged [`wc_create_refund` implementation](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/wc-order-functions.php#L570),
[WooCommerce's refund guide](https://woocommerce.com/document/woocommerce-refunds/), and the
[Stripe refund API](https://docs.stripe.com/api/refunds/create). Stripe creates refunds against a
charge or PaymentIntent, accepts an optional partial amount, and reports a provider status that
can be pending before it succeeds or fails. This increment handles charge-backed Checkout
Payments and does not claim complete WooCommerce refund parity.

Reference check date: 2026-12-20. WooCommerce source is pinned to the 11.3.2 tag. Stripe and
TanStack CMS documentation links below were consulted on that date; the repository's CMS guidance
is pinned to commit `41e86d5baadbfb75f15354a5ce45a790b9bb54e6`.

## Implemented contract

- Hosts opt in through `orderRefunds.authorize`. The host receives the authenticated staff
  session, request, order ID, `request_stripe` action, and the active storage transaction.
- Calls require an authenticated, non-agent staff session with CMS `content.read` and `content.publish`, plus a host
  grant for the specific order. Agent and API-key sessions are denied.
- Only a paid, single-store Stripe Checkout order is eligible. The operation rejects offline
  payment snapshots and any persisted marketplace state. Before submission it checks the stored
  Stripe account, test/live mode, Checkout Session ID, PaymentIntent ID, paid amount, currency,
  and captured charge. The provider boundary also rejects charges with transfer data.
- Staff send an integer amount in minor units and a UUID request ID. Currency and maximum order
  amount come from the saved order. Client-supplied prices and provider IDs are not accepted.
- The request ledger is stored privately on the order. TanCommerce commits a pending reservation
  before making the Stripe call. A stable request key is derived from the order ID and UUID and
  is sent to Stripe both as the API idempotency key and as private refund metadata.
- Replaying a completed or failed UUID returns the prior state. Replaying a pending or uncertain
  UUID performs provider readback only; it does not send a second refund request. TanCommerce
  examines bounded refund-list pages and requires exactly one matching refund with the expected
  charge, PaymentIntent, amount, currency, and request metadata.
- Stripe `succeeded` is recorded as a confirmed refund. `pending` and `requires_action` stay
  reserved. `failed` and `canceled` release the reservation. A timeout or inconsistent response
  remains unknown and reserved so a new request cannot consume the same balance.
- The order's `refundedAmount` and payment status are updated only from confirmed refunds. Its
  fulfillment status remains intact. Manual offline records and Stripe refunds use one ledger and
  share the order amount cap.
- For itemized refunds, staff may request inventory restoration. TanCommerce waits for Stripe
  confirmation before applying it, and restores only selected quantities whose checkout attempt
  records an inventory reduction. The refund remains recorded if the stock update fails; the same
  request can retry the restock after the variant issue is fixed.
- The generic `stripePaymentProvider.capabilities.refunds` flag remains false; this action is a
  checkout-specific operation and does not claim generic provider refund support.

## Acceptance scenarios

1. Authorized staff submits a partial Stripe refund for a saved paid order. Stripe receives the
   exact order-derived currency, requested amount, charge, and stable idempotency key. On verified
   success the private ledger and `refundedAmount` update atomically, and the response omits the
   Stripe refund ID, customer data, and reason.
2. Retrying the same UUID and payload does not submit another Stripe POST. A changed amount or
   reason under the same UUID is rejected.
3. A pending refund reserves its amount. A different request that would exceed the unreserved
   balance is rejected, including when it arrives while the first provider call is unresolved.
4. A timed-out Stripe request remains unknown and reserved. A later retry reads provider state;
   one exact matching succeeded refund updates the ledger, while absent, duplicate, mismatched,
   malformed, or unavailable readback remains unresolved and reserved.
5. A verified Stripe failure or cancellation releases the reservation without increasing the
   confirmed refund total. A failed environment or account identity check does not issue a
   provider POST.
6. Unauthenticated, agent, API-key, non-publishing, or host-denied staff access does not create a
   refund claim. Host authorization is rechecked before the result is committed.
7. Offline, marketplace, Connect-transferred, unpaid, malformed, or changed-identity orders are
   rejected. Marketplace refunds remain on the separate marketplace refund flow.
8. Two concurrent refund claims cannot reserve more than the remaining order amount. Storage
   revision checks prevent a stale provider result from overwriting newer order state.
9. A successful full refund updates the payment status to refunded without changing an already
   fulfilled order's fulfillment status.
10. An itemized Stripe refund with restock requested does not change inventory while pending or
    unknown. A verified success restores the selected checkout-reduced quantity once, including on
    readback retry. A missing, deleted, or invalid variant leaves the confirmed refund intact and
    marks restock failed for staff retry.

## Evidence state

| Stage                  | State                             | Evidence                                                                                                                                                                         |
| ---------------------- | --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Specified              | Passed for this bounded increment | This document and the WooCommerce 11.3.2 tagged source reference above                                                                                                           |
| Implemented            | Passed locally                    | Opt-in core operation, private refund ledger, Stripe Checkout identity verification, request idempotency, and reconciliation path                                                |
| Locally verified       | Passed on 2026-12-20              | Full readiness: 896 core tests passed, 24 skipped; focused Stripe tests cover unknown readback, confirmation, exact-once restock, duplicate replay, and account/access failures. |
| Provider/host verified | Not established                   | No representative host authorization implementation or merchant Stripe account was exercised                                                                                     |
| Released               | Not established                   | No published artifact or clean-install evidence is part of this slice; package publication remains a separate gate                                                               |

## Remaining gaps and exclusions

This does not complete WooCommerce core refund parity. It does not provide a dedicated refund
report, asynchronous webhook or scheduled reconciliation, fractional item quantities, arbitrary
custom line-item amounts, refunds to a payment method other than the configured Stripe Checkout
account, or any Stripe Connect/marketplace refund. Integer quantity-selected line refunds and
server-derived tax allocation are described in [M05 partial line quantity refunds](m05-partial-line-quantity-refunds.md).
The starter screen and its evidence are recorded separately in [M05 starter refund administration](m05-refund-admin.md).
Hosts must keep the same Stripe account and test/live environment available for reconciliation.
Unknown provider outcomes deliberately block use of the reserved balance until a later exact
readback succeeds or a host-supported recovery process resolves it.

## References

- [WooCommerce 11.3.2 refund creation](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/wc-order-functions.php#L570)
- [WooCommerce refund guide](https://woocommerce.com/document/woocommerce-refunds/)
- [Stripe create a refund API](https://docs.stripe.com/api/refunds/create)
- [Stripe idempotent requests](https://docs.stripe.com/api/idempotent_requests)
- [Stripe refund states and timing](https://docs.stripe.com/refunds)
- TanStack CMS pinned by this repository: [storage transactions](https://github.com/TanStack/cms/blob/41e86d5baadbfb75f15354a5ce45a790b9bb54e6/docs/architecture/storage.md),
  [authentication](https://github.com/TanStack/cms/blob/41e86d5baadbfb75f15354a5ce45a790b9bb54e6/docs/architecture/authentication.md),
  and [operations registry](https://github.com/TanStack/cms/blob/41e86d5baadbfb75f15354a5ce45a790b9bb54e6/docs/mcp/operations-registry.md).
