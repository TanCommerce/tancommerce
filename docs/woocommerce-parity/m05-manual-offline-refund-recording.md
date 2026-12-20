# M05 manual offline refund recording

## Scope and comparison

This increment covers the staff-recorded manual refund path for confirmed offline-payment
orders. It maps to the WooCommerce 11.3.2 refund record and bounds behavior in the tagged
[`wc_create_refund` implementation](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/wc-order-functions.php#L570)
and the [refund amount validation](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/wc-order-functions.php#L608).
TanCommerce records a merchant attestation after an external refund has already occurred. It does
not claim provider confirmation.

The implementation uses TanStack CMS `defineOp`, the system storage transaction, and
`commitDocument`. Staff and tenant authorization remain host-owned and are checked before the
order update commits. This follows the CMS pinned by the repository at
[`41e86d5`](https://github.com/TanStack/cms/tree/41e86d5baadbfb75f15354a5ce45a790b9bb54e6),
including its [actor model](https://github.com/TanStack/cms/blob/41e86d5baadbfb75f15354a5ce45a790b9bb54e6/docs/architecture/actors.md),
[authentication guidance](https://github.com/TanStack/cms/blob/41e86d5baadbfb75f15354a5ce45a790b9bb54e6/docs/architecture/authentication.md),
[storage transaction guidance](https://github.com/TanStack/cms/blob/41e86d5baadbfb75f15354a5ce45a790b9bb54e6/docs/architecture/storage.md),
and [operations registry](https://github.com/TanStack/cms/blob/41e86d5baadbfb75f15354a5ce45a790b9bb54e6/docs/mcp/operations-registry.md).

## Implemented contract

- A host opts in with `orderRefunds.authorize`, which receives the authenticated staff session,
  request, order ID, `record_manual` action, and storage transaction.
- The operation requires a human staff session with `content.read` and `content.publish`. Agent
  calls, API-key sessions, missing staff identity, and host-denied order grants fail closed.
- Only a paid order with a matching offline-payment snapshot and private, unpublished receipt is
  accepted. Receipt order, checkout attempt, method, outcome, amount, and currency must match the
  order snapshot. The order and checkout attempt are read from private storage. Marketplace orders
  are rejected and remain on their existing workflow.
- The positive refund amount is supplied in integer minor units. Currency is derived from the
  stored order and is never accepted from the caller.
- The merchant supplies an external action reference. TanCommerce stores this reference and an
  optional reason in the private order refund ledger. The operation response omits both values.
- A UUID request ID plus an immutable digest makes retries idempotent. A changed request using the
  same UUID, a repeated external reference, malformed stored data, or a total beyond the order
  amount is rejected.
- The ledger, `refundedAmount`, and payment status are updated together with the order revision.
  Concurrent refunds cannot make the recorded total exceed the order amount. An already fulfilled
  order retains its fulfillment status while its payment status records the refund.

## Acceptance scenarios

1. Authorized staff records a partial bank-transfer refund. The private ledger and order total
   change atomically, currency is taken from the order, and the response contains no external
   reference or customer details.
2. Retrying the same UUID and details returns a duplicate result without appending another ledger
   entry. Reusing the UUID with changed details is rejected.
3. An amount above the remaining order balance, zero or negative amount, blank external reference,
   duplicate external reference, or inconsistent stored ledger is rejected.
4. Unauthenticated, agent, API-key, non-publishing, or host-denied staff access does not mutate
   the order.
5. Unpaid orders, absent or mismatched offline receipts, and Stripe or marketplace orders are
   rejected. Marketplace refunds continue to use the separately authorized marketplace flow.
6. A malformed stored refund ledger is rejected without changing the order.
7. Two simultaneous partial refunds that individually fit but together exceed the remaining
   balance cannot both commit.
8. A full refund changes the payment status to refunded. A previously fulfilled order retains its
   fulfillment status.

## Evidence state

| Stage                  | State                             | Evidence                                                                                                                               |
| ---------------------- | --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Specified              | Passed for this bounded increment | Approved M05 roadmap and REF-01/REF-03 reference rows                                                                                  |
| Implemented            | Passed for this bounded increment | Core operation, private order fields, opt-in host authorization, and client operation type coverage                                    |
| Locally verified       | Passed on 2026-12-20              | Core tests, full `vp check`, serialized recursive build, public-package `publint`, declaration scan, and repository hygiene all passed |
| Provider/host verified | Not established                   | No representative host or provider readback. The flow records staff attestation only                                                   |
| Released               | Not established                   | No package publication or clean-install verification                                                                                   |

The core suite passed with 876 tests and 24 skipped. `vp check` passed for 501 files. The
serialized recursive build completed all nine tasks. The default parallel recursive build can
overlap the root build script with package builds and hit Vite's build lock, so verification used
`vp run -r --concurrency-limit 1 build`.

## Remaining gaps and exclusions

This is not M05 or WooCommerce refund parity. It does not initiate or verify a Stripe refund,
record a refund made in the Stripe Dashboard, restock inventory, identify returned quantities,
allocate line-item/shipping/fee/tax amounts, or provide a dedicated refund report. Those behaviors
remain required or unresolved in their respective parity rows. A manual record is evidence of
what an authorized staff member entered, not independent proof of an external refund. The starter
screen for this operation is described in [M05 starter refund administration](m05-refund-admin.md).
