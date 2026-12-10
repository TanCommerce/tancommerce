# Implementation Plan for Stripe Checkout

**Date** 2026-12-10

**Input** [Checkout reliability specification](./spec.md)

The private cart is the starting point. Shoppers reopen it through their host-verified session.
Checkout reads current variant prices and availability from TanStack CMS, presents the amount for
review, and starts Stripe only once the shopper confirms the current payable total and the store
has reserved stock.

## Delivery sequence

| Slice                  | Scope                                                                                                                                                                                                                                                                                                                    | Acceptance                                                                                                                                                                                                      |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Merchandise quote      | Reprice the owner's cart from published products and active published variants. Return current line subtotals, currency, and each price change.                                                                                                                                                                          | A catalog edit changes the quote served by the real CMS HTTP handler. Anonymous callers and other shoppers cannot retrieve it. Unavailable or mixed-currency carts fail.                                        |
| Confirm and reserve    | Add server-calculated shipping, discounts, and tax as configured by the store. Bind the final review to the owner and exact cart revision, line pricing, currency, adjustments, and seller allocation. On confirmation, revalidate and atomically reserve stock and persist the immutable attempt before calling Stripe. | A stale quote requires another review. Two shoppers cannot both reserve the last unit. Identical retries resume the existing attempt, even after an interrupted response.                                       |
| Stripe hosted checkout | Create one Checkout Session for the accepted attempt using a stable Stripe idempotency key. Recover a lost response against the original attempt. Verify the raw-body signature, account, provider reference, amount, and currency before settlement. Track each required effect and expose private order status.        | Early, duplicated, mismatched, and interrupted notifications satisfy FR-003 through FR-007. Late paid attempts without stock become fulfillment exceptions. Returning from Stripe reads the verified status.    |
| Stripe Connect parity  | Support connected account onboarding and status, trusted seller attribution, configurable platform commission, hosted and on-site checkout, seller order visibility, payout reporting, and full and partial refunds. Use a destination charge for a single eligible seller.                                              | In Stripe test mode confirm platform-only and single-seller payments, pending accounts, seller isolation, reconciliation of charges and payouts, and safe refund/reversal retries.                              |
| Mixed-seller checkout  | Accept carts with multiple sellers or a mix of seller and platform items. Use one platform charge and separate transfers for eligible sellers.                                                                                                                                                                           | One shopper payment, exact allocation per seller, no duplicate transfer under concurrent retries, and reconciled partial refunds and reversals. Unsupported account or region combinations stop before payment. |

Full and partial refund execution belongs to the Connect parity slice. The checkout reliability
spec covers pricing, reservation, and settlement first.

## Implementation constraints

- Keep the plugin's CMS definition build-safe. Extend the runtime with `defineOp` operations
  using the host's verified shopper session. Use direct trusted writes and unpublished records.
  Pass Stripe secrets through the server environment.
- Keep the pinned TanStack CMS integration and verify behavior with its HTTP handler and
  PostgreSQL-compatible PGlite adapter. Before reservation work, verify the supported transaction
  or conditional write primitive on the public storage boundary. An in-memory lock or a sequence
  of independent document writes cannot guarantee the last unit across workers.
- Persist Stripe Checkout Session, payment or charge, transfer, and refund references when
  applicable. Reconcile retries and asynchronous events against the original attempt and
  seller allocations. Keep transfer and reversal status separate from shopper payment status.
- Calculate seller attribution from the merchant's catalog. Require an explicit platform-owned
  or seller-owned classification before a Connect payment. Snapshot seller accounts, commission,
  allocated discount and rounding, and who retains shipping and tax. Show the shopper the full
  amount before confirmation and reconcile the allocations to that amount in minor units.
- For destination charges, verify that the transfer and retained application fee match the
  accepted allocation, including platform-retained shipping or tax. Select refund and reversal
  amounts from the recorded allocation. With separate charges and transfers, use
  `transfer_group` and the source charge for correlation. Initiate seller transfers after
  successful payment and apply explicit reversals from the stored allocation. Persist each
  refund request before calling Stripe so a lost response resumes the same request.

See the [research and Stripe references](./research.md), [data model](./data-model.md),
[quote operation contract](./contracts/checkout-quote.md), and [validation guide](./quickstart.md).
