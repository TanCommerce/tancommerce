# Implementation Plan for Stripe Checkout

**Updated** 2026-12-11

**Spec Kit feature** `001-checkout-reliability`

**Input** [Checkout reliability specification](./spec.md)

The private cart is the starting point. Shoppers reopen it through their host-verified session.
Checkout reads current variant prices and availability from TanStack CMS, presents the amount for
review, and starts Stripe only once the shopper confirms the current payable total and the store
has reserved stock. The clarified scope adds staff payment replay, stock allocation retries for
paid exceptions, verified shopper cancellation, and one-time guest order recovery.

## Technical context

| Area                 | Design baseline                                                                                                                                                                             |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Language and tooling | TypeScript on Node 22.18+, Vite+ and pnpm. Use the workspace dependency catalog.                                                                                                            |
| CMS and host         | TanStack CMS at `41e86d5baadbfb75f15354a5ce45a790b9bb54e6`, verified against upstream `main`. The TanStack Start starter exercises the same public core operations that a custom host uses. |
| Storage              | CMS collections and the public Postgres adapter. Use PGlite for fast integration tests and PostgreSQL for concurrent writes.                                                                |
| Payment and mail     | Stripe SDK 23.3.0 for Checkout and verified capture. CMS event delivery and the injected `setMailAdapter` for guest recovery email.                                                         |
| Runtime constraints  | Short database transactions around persisted effects. Stripe and mail calls run outside stock-locking transactions. Recovery requests reply after enqueueing and before mail dispatch.      |
| Scope                | One platform-owned order in one currency. Verify by affected order, Stripe reference, and held variants.                                                                                    |

## Constitution check

The original design was checked against constitution 1.1.0. Constitution 1.2.0 adds
integration gates in the next section; those gates and runtime acceptance remain open.

| Principle                       | Design check                                                                                                                                                                                               |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| I. Public CMS APIs              | Trusted `defineOp` operations, public storage transactions, staff permissions and the CMS outbox provide the seams.                                                                                        |
| II. Definition and runtime      | Build-time collections contain shapes and publication guards. Stripe credentials, mail, checkout operations and authorization stay in the server runtime.                                                  |
| III. Server-authoritative price | Verified Stripe account, Session, capture and minor-unit currency and amount match the immutable review. Staff replay preserves that review and the original verified payment.                             |
| IV. Verified payment effects    | Signed intake persists each verified event once. Direct trusted writes and transactional stock, order and event effects preserve idempotency across webhook retries, staff retries and cancellation races. |
| V. Staff and shopper isolation  | CMS staff retry grants are server-derived. Ordinary shopper identity stays with the host. A redeemed guest grant authorizes only one paid order. Verify privacy through the actual CMS read paths.         |
| VI. Test-driven development     | Each new behavior is delivered through one failing public-interface test followed by its minimal implementation. Repeat for each scenario and defer refactoring to review.                                 |

## CMS seam reconciliation

Constitution 1.2.0 expands the integration gates; the earlier design check does not by itself
prove them. T052–T057 in the task list are additional acceptance and documentation work for this checkout
slice. Preserve existing task completion records, and leave new gates open until verified.

- **Operations and agent policy (FR-012, SC-007; T052–T053).** Inventory registered checkout
  and recovery operations and their `agent` exposure. Use the headless starter's contract-test
  approach: for each registered operation, exercise allowed and denied calls, invalid input, errors,
  and stored effects through its enabled HTTP and typed-client paths, and MCP only when explicitly
  enabled. Keep the raw-body webhook and guest-recovery endpoints on their dedicated validated
  contracts. Verify that disabled actions are absent from agent tools. Infer client types from registered operations
  where the pinned CMS supports it; track any upstream type limitation with evidence. Apply the
  operation inventory, per-actor authorization, normalized result/error comparison, and explicit
  agent policy in [spec.md](./spec.md#cms-integration-acceptance-details).
- **Existing host and storage (FR-014, SC-008; T054).** Exercise an existing host's real session
  and route integration, retained host data, and host/CMS migrations alongside checkout. Test
  the supported atomic PostgreSQL adapter and an unsupported adapter's actionable failure.
  PGlite is a starter/test choice, not an unconditional host requirement. Compare the host's
  route response, authenticated sessions, existing records, and migration history before and after
  integration. Unsupported, missing, non-atomic, or read-only storage must fail before reservation
  or provider requests with the `NOT_CONFIGURED` guidance defined by the spec.
- **Public admin tools (FR-013, SC-008; T055).** Test the mounted recovery UI and operations
  with an admin, explicitly granted staff, denied staff, shopper, and anonymous caller. Use
  public CMS primitives where appropriate without letting shell permissions override a host grant.
- **Actor and tenancy boundary (FR-015; T056).** Document this slice as single-tenant and avoid
  multi-tenant or seller-isolation claims. A future tenant feature must scope all enabled generic,
  search, media, and agent paths at the data boundary and test cross-tenant access.
- **Governance (FR-016; T057).** Keep authorized, attributed, atomic and idempotent trusted
  transactions immediate; use CMS review for applicable editorial and agent proposals. Use the
  spec's effect-specific transaction, idempotency, attribution, and audit requirements. Record
  the distinction between upstream S3 prose and its ecommerce/membership direct-write examples.
- **Public catalog edge boundary (T058, follow-on).** Inventory the existing catalog server import
  and upstream read API. Record the design, required bundle test, and limitations as a follow-on;
  implement and pass that test when upstream supports it before claiming edge compatibility.
  This checkout slice does not claim edge support or require speculative catalog replacement.

Reference the upstream [starter catalog](https://github.com/TanStack/cms/tree/main/starters),
[headless integration](https://github.com/TanStack/cms/blob/main/starters/headless-api/CMS-INTEGRATION.md),
[existing-app integration](https://github.com/TanStack/cms/blob/main/starters/existing-app/CMS-INTEGRATION.md),
[contact-cards integration](https://github.com/TanStack/cms/blob/main/starters/contact-cards/CMS-INTEGRATION.md),
and [fleet limitations](https://github.com/TanStack/cms/blob/main/starters/multi-tenant-fleet/CMS-INTEGRATION.md).

## Delivery sequence

| Slice                  | Scope                                                                                                                                                                                                                                                                                                             | Acceptance                                                                                                                                                                                                      |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Merchandise quote      | Reprice the owner's cart from published products and active published variants. Return current line subtotals, currency, and each price change.                                                                                                                                                                   | A catalog edit changes the quote served by the real CMS HTTP handler. Anonymous callers and other shoppers cannot retrieve it. Unavailable or mixed-currency carts fail.                                        |
| Confirm and reserve    | Calculate platform-only shipping, discounts, and tax from trusted host context as configured by the store. Bind the review to the owner, cart revision, line pricing, currency, and itemized adjustments. Revalidate and atomically persist the accepted payable quote and hold before calling Stripe.            | A changed pricing input requires another review, even when the payable amount is unchanged. Two shoppers cannot both reserve the last unit. An identical retry resumes the existing attempt.                    |
| Stripe hosted checkout | Create one Checkout Session for the accepted attempt using a stable Stripe idempotency key. Recover a lost response against the original attempt. Verify the raw-body signature, account, provider reference, amount, and currency before settlement. Track each required effect and expose private order status. | Early, duplicated, mismatched, and interrupted notifications satisfy FR-003 through FR-007. Late paid attempts without stock become fulfillment exceptions. Returning from Stripe reads the verified status.    |
| Staff recovery         | Reuse the persisted-event processor for staff payment replay and the existing stock locks for fulfillment retry. Apply the shared staff permission with an audit record.                                                                                                                                          | An authorized retry after Stripe delivery ends can settle once. A fulfillment retry honors other holds, and two retries converge on one ready order. Staff without a grant cannot mutate either flow.           |
| Explicit cancellation  | Add a shopper-only cancel operation that verifies terminal unpaid Session evidence before releasing stock.                                                                                                                                                                                                        | Stripe return preserves the hold. Repeated cancellation releases it once. Paid or uncertain outcomes follow the existing payment status path.                                                                   |
| Guest order recovery   | Queue a generic request, send a one-time link through the host mail adapter, and issue a scoped order read grant after redemption.                                                                                                                                                                                | Valid links recover one paid guest order. Concurrent redemption succeeds at most once. Request responses remain uniform for eligible and ineligible orders.                                                     |
| Stripe Connect parity  | Support connected account onboarding and status, trusted seller attribution, configurable platform commission, hosted and on-site checkout, seller order visibility, payout reporting, and full and partial refunds. Use a destination charge for a single eligible seller.                                       | In Stripe test mode confirm platform-only and single-seller payments, pending accounts, seller isolation, reconciliation of charges and payouts, and safe refund/reversal retries.                              |
| Mixed-seller checkout  | Accept carts with multiple sellers or a mix of seller and platform items. Use one platform charge and separate transfers for eligible sellers.                                                                                                                                                                    | One shopper payment, exact allocation per seller, no duplicate transfer under concurrent retries, and reconciled partial refunds and reversals. Unsupported account or region combinations stop before payment. |

The current spec covers platform-only pricing, reservation, settlement, and the recovery paths
above. Seller allocation,
Connect, mixed-seller transfers, and full and partial refund execution belong to follow-on slices.

## Project structure and delivery order

- `packages/core/src` owns the existing checkout capture, start, settlement and webhook modules.
  Add the recovery and cancellation operations at the runtime boundary and extend the private
  collection shapes under `collections/`. Reuse the host mail seam in `mail.ts`.
- `packages/core/tests/cart.test.ts` currently holds the checkout integration fixture. Extend it
  or extract shared fixtures when adding focused recovery tests.
- `packages/starter/src` supplies host shopper identity and the checkout, result, cancellation and
  guest recovery routes. Register observation and action interfaces for staff in the CMS host.
- `specs/001-checkout-reliability` contains the spec, plan, research, data model, contracts, quickstart,
  and the separate task list. Refresh the task list against this plan in the task phase.

Preserve the existing local Session startup, webhook and settlement paths. Build staff replay and
fulfillment retry on their transaction and permission boundaries. Add the owner-only cancellation
path to the starter checkout flow. Add guest recovery to the starter result flow after the host can
distinguish guest checkout and supply a mail adapter. Finish with the scenarios in the
[verification guide](./quickstart.md).

Implement each delivery slice with the `tdd` skill. Choose one behavior from the acceptance
scenarios, write and run one test through the relevant public interface, and observe its expected
failure before making the smallest change that passes it. Repeat for the remaining scenarios.
For existing behavior, run the relevant test first and retain a passing baseline. Trusted state
reads can support the acceptance evidence alongside assertions through public operations. Review
and refactor after the red-to-green cycles.

## Baseline checkout integration tests

Reuse the [cart integration setup](../../packages/core/tests/cart.test.ts). Register the plugin in
the real TanStack CMS, use `createCmsApiHandler` for shopper and CMS requests, and seed a published
product and variant in an isolated PGlite database. Use the fixture's separate shopper and staff
sessions. For settlement cases, confirm and start the hosted session through the CMS handler,
verify that the expected Stripe Session ID was persisted, and deliver the corresponding verified
event through the notification handler. Inspect persisted state with trusted CMS reads alongside
the shopper-facing responses.

1. **Shopper catalog write denial (US1, scenario 3).** Call the CMS `save` operation with the
   shopper session and an attempted variant price change. Assert the request is denied and reread
   the stored variant to verify its original price.
2. **First-delivery payment success (US2, scenario 5).** Deliver a matching paid
   `checkout.session.completed` for the stored Session. Read back exactly one private paid order
   with the confirmed amount, currency, and verified PaymentIntent ID. Verify each variant's stock
   fell by the purchased quantity once.
3. **Definitive payment decline (US2, scenario 6).** For a separate checkout with a matching stored
   Session, deliver a verified `checkout.session.async_payment_failed` with an unpaid delayed
   payment. Assert failed shopper status, no paid or fulfillable order, unchanged on-hand stock,
   and a released hold. Test an individual retryable card failure separately and assert it does
   not release an otherwise active hold.

Also verify the order-write boundary from US1 scenario 2. Use anonymous and other-shopper sessions
to exercise generic CMS order writes. Confirm denial and reread the order and revision through
trusted CMS access. The [payment contract](./contracts/checkout-payment.md) defines the status and
notification entry points and the early-event response and replay ownership.

## Platform-only checkout edge cases

Reuse the same CMS HTTP and PGlite fixture for these cases. They refine the existing payable quote,
verified outcome, and fulfillment exception contracts for the platform-only release.

1. **Unavailable shipping method at the same price (US1 scenario 4, T006).** Resolve the selected
   method against live trusted host options on quote and confirmation. Bind the selected method
   identity to the existing opaque `version`. When staff withdraw the selected method, return a
   `409` without automatically choosing the equally priced replacement. Confirm that the host can
   supply a new valid selection, but the shopper must review and confirm its version before any
   stock hold or Stripe Session is created. [DashCommerce shipping requote tests](https://github.com/emdashCommerce/dashcommerce/blob/8b59911e7d7c6cb47f079707dae81bc2b6f019f2/packages/core/test/payment-integrity.test.ts#L214-L253)
2. **Matching Session with missing or mismatched capture (US2 scenario 7, T015).** For a verified
   paid Session, read its linked PaymentIntent from the same Stripe account. Require `succeeded`,
   exact integer `amount_received`, and matching normalized currency before marking the attempt
   paid. If facts are unavailable, keep the event recoverable and return `503`. If retrieved facts
   definitively mismatch, retain the event as ignored and acknowledge it. In both cases keep the
   attempt unsettled and emit a staff-visible diagnostic with the checkout and Stripe references and
   expected and observed amounts and currencies. Use the existing CMS host logging boundary for the
   diagnostic. Verify no paid order or stock decrement. [DashCommerce capture reconciliation](https://github.com/emdashCommerce/dashcommerce/blob/8b59911e7d7c6cb47f079707dae81bc2b6f019f2/packages/core/src/orders/create.ts#L286-L307)
3. **Staff reduces stock during an active hold (US3 scenario 4, T026).** Confirm and start a cart
   with at least two variants, then lower one variant's stock using the authenticated CMS staff
   path while the hold is still active. At settlement, lock and check every line before applying
   inventory effects. If a line cannot be allocated, release the unusable hold and record the
   verified payment using the existing fulfillment exception path. Reread each variant and verify
   all stock counts match their post-edit values and the order is visible for resolution.
   [DashCommerce inventory guard](https://github.com/emdashCommerce/dashcommerce/blob/8b59911e7d7c6cb47f079707dae81bc2b6f019f2/packages/core/src/inventory/decrement.ts#L75-L92)

## Implementation constraints

- Keep the plugin's CMS definition build-safe. Extend the runtime with `defineOp` operations
  using the host's verified shopper session. Use direct trusted writes and unpublished records.
  Pass Stripe secrets through the server environment.
- Keep the pinned TanStack CMS integration and verify behavior with its HTTP handler and
  PostgreSQL-compatible PGlite adapter. Use the same public Postgres transaction and variant locks
  for settlement, fulfillment retry and hold transitions. Verify concurrency across connections.
- Persist the Stripe account, Session, and payment references needed for replay and reconciliation.
  The notification handler owns signature verification and idempotent event recording. It returns
  a retryable response for a verified early event. Once session startup has saved the reference,
  it invokes the same notification processor used by provider redelivery.
- Freeze the [payable review](./contracts/checkout-quote.md) before starting Stripe and match
  verified outcomes to its amount and currency. Use the [data model](./data-model.md) for the
  canonical checkout attempt, payment confirmation, and order fields and state transitions.

## Follow-on Connect constraints

- Derive seller attribution from the catalog. Require explicit platform or seller ownership.
  Snapshot seller accounts, commission, allocated discounts and rounding, and who retains
  shipping and tax. Reconcile allocations to the displayed total in minor units.
- For destination charges, reconcile the transfer and retained fee against the accepted allocation.
  For separate charges and transfers, correlate with `transfer_group` and the source charge.
  Initiate transfers after successful payment and track transfer and reversal status separately
  from shopper payment. Record each refund request before calling Stripe so retries use the same
  identity and amounts from the stored allocation.

See the [research and Stripe references](./research.md), [data model](./data-model.md),
[quote operation contract](./contracts/checkout-quote.md),
[payment and staff recovery contract](./contracts/checkout-payment.md),
[guest recovery contract](./contracts/guest-order-recovery.md), and [validation guide](./quickstart.md).
