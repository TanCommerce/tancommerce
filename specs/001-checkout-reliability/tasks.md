---
description: "Dependency-ordered implementation and acceptance tasks for checkout reliability"
---

# Tasks: Checkout Reliability

**Input** [Spec](./spec.md), [Stripe checkout plan](./plan.md), [data model](./data-model.md),
[design decisions](./research.md), [quote contract](./contracts/checkout-quote.md),
[payment contract](./contracts/checkout-payment.md), [guest recovery contract](./contracts/guest-order-recovery.md), and [quickstart](./quickstart.md).

**Prerequisites** Use the [constitution](../../.specify/memory/constitution.md) and the pinned CMS
revision prepared by `cms:prepare`. The working copy already includes private carts, merchandise
quotes, and stock confirmation. Verify that baseline before changing those paths.

**Tests** Use fresh PGlite databases and the actual CMS HTTP handler for acceptance. Use controlled
Stripe fixtures for repeatable provider outcomes. Use a disposable PostgreSQL database for the
checkout concurrency checks across connections.

## Format

- `[P]` marks tasks that can run in parallel once their dependencies are complete.
- `[US1]`, `[US2]`, and `[US3]` identify the stories in the spec.
- Paths are repository-relative unless presented as document links.
- Task IDs are stable references. Follow the dependency order below when a later-added ID appears in an earlier story.

## Test-first execution

Follow the constitution and the `tdd` skill for each new behavior. Test and implementation
task descriptions group related acceptance criteria and affected files for traceability. They
are not separate bulk execution phases. Pick one scenario in a test task, write and run one
public-interface behavior test, observe its expected failure, and implement only the change
needed to pass it in the corresponding implementation task. Repeat the cycle for the other
scenarios. Mark each task complete when its own scope is finished, even if a paired task also
contains later scenarios. Defer refactoring to review.

For a behavior already present in the working copy, run the relevant existing test first. A
passing baseline establishes the current behavior. Apply a red-to-green cycle to each missing
behavior or regression without intentionally breaking the baseline. Use trusted persisted-state
reads as additional evidence alongside the public-interface assertions in acceptance scenarios.
For T052–T057, apply the same test-first cycle to any missing behavior identified during
verification, using the operation, host, or UI boundary named in the task.

| Acceptance tasks | Implementation tasks | Behavior slices                                                          |
| ---------------- | -------------------- | ------------------------------------------------------------------------ |
| T005–T007        | T008–T012            | Private cart, current quote, review, reservation, and shopper access     |
| T013–T018        | T019–T024            | Session startup, verified outcomes, evidence checks, retries, and status |
| T025–T027        | T028–T029            | Last-unit allocation, release, and late-payment exceptions               |
| T033, T035       | T034, T036           | Staff authorization, recovery listings, audit, and payment replay        |
| T037, T039       | T038, T040           | Fulfillment retry and verified cancellation                              |
| T051             | T010                 | Confirmation-time shopper classification                                 |
| T041             | T042–T046            | Guest recovery request, redemption, and scoped order access              |
| T047             | T048                 | Staff recovery interface                                                 |
| T049             | T050                 | Shopper cancellation interface                                           |

For a scenario spanning several implementation tasks, make only the changes needed for that
one test across those tasks. Each later scenario gets its own red-to-green cycle. Setup and
baseline checks T001–T004 and cross-cutting verification T030–T032 support these cycles.

## Phase 1: Setup (Shared Infrastructure)

- [x] T001 Prepare pinned CMS packages with `vp run cms:prepare`, install with `vp install --frozen-lockfile`, and verify the current cart, quote, and reservation baseline using `packages/core/tests/cart.test.ts` and `specs/001-checkout-reliability/quickstart.md`.
- [x] T002 Verify that the split CMS plugin entries register in a real host and that the definition loads without the server engine, using `packages/core/tests/plugin.test.ts` and `packages/starter/src/cms.definition.ts`.

## Phase 2: Foundation (Shared Test Setup and Storage)

- [x] T003 Share the existing setup from `packages/core/tests/cart.test.ts` with the payment and inventory suites through `packages/core/tests/checkout-fixture.ts`. Keep a fresh CMS instance and PGlite store per case, separate owner, other-shopper, guest and staff sessions, and the disposable PostgreSQL option.
- [x] T004 Verify the atomic checkout boundary and rollback through the existing reservation test in `packages/core/tests/cart.test.ts` and the pinned adapter behavior described in `specs/001-checkout-reliability/research.md`. Preserve the transaction and locking behavior in `packages/core/src/checkout-store.ts`.

## Phase 3: User Story 1 - Check out a private cart at the current price (P1)

**Goal** The owner can review the full current total and confirm it against a private cart.

**Independent test** Use the real CMS handler to reopen a seeded private cart, deny a shopper's
catalog write, publish a price change as staff, and require a fresh confirmation before reserving
stock. Complete the order access portion of US1 scenario 2 with T018 when persisted orders exist.

### User Story 1 acceptance scenarios

- [x] T005 [US1] Verify the [private cart contract](./contracts/cart.md) through the existing ownership, persistence, anonymous access, and CMS read tests in `packages/core/tests/cart.test.ts`.
- [x] T006 [US1] Extend the [quote and confirmation contract](./contracts/checkout-quote.md) tests in `packages/core/tests/cart.test.ts`. Assert configured amounts appear in the payable review and stale confirmation creates no attempt. For US1 scenario 4, withdraw the selected shipping method with an equally priced alternative available. Assert CMS HTTP returns `409`, PGlite contains no new reservation, and Stripe receives no Session request. Verify confirmation succeeds only after the host supplies the new selection and the owner accepts its version. Retain the zero-default, adjustment-change with the same total, and identical-retry cases.
- [x] T007 [US1] Add the shopper catalog write denial acceptance test in `packages/core/tests/cart.test.ts` (US1 scenario 3). With the existing CMS HTTP and PGlite fixture, call the CMS `save` operation as a signed-in shopper and assert denial and the unchanged persisted variant price.

### User Story 1 implementation scope

- [x] T008 [US1] Check existing cart persistence in `packages/core/src/cart-store.ts` and its collection in `packages/core/src/collections/index.ts` against [data-model.md](./data-model.md#private-cart) fields `Private cart.CMS document ID`, `Private cart.published`, `Private cart.items`, and `Private cart._revision`. Preserve caller-derived ownership and typed, single-currency lines.
- [x] T009 [US1] Preserve [data-model.md](./data-model.md#merchandise-quote) fields `Merchandise quote.version`, `Merchandise quote.currency`, `Merchandise quote.items`, `Merchandise quote.subtotal`, and `Merchandise quote.priceChanges` in `packages/core/src/checkout-quote.ts` and `packages/core/src/types.ts`. Implement [data-model.md](./data-model.md#payable-review) fields `Payable review.version`, `Payable review.adjustments`, and `Payable review.payableAmount` using trusted host pricing context for platform-only sales. Revalidate the selected shipping method at quote and confirmation, include its identity in the existing version, and reject an unavailable selection without substitution as specified in [plan.md](./plan.md#platform-only-checkout-edge-cases).
- [x] T010 [US1] Persist the accepted payable review and complete hold atomically in `packages/core/src/checkout-store.ts` and `packages/core/src/collections/index.ts`. Implement [data-model.md](./data-model.md#checkout-attempt-and-stock-hold) fields `Checkout attempt and stock hold.CMS document ID`, `Checkout attempt and stock hold.cartKey`, `Checkout attempt and stock hold.quote`, `Checkout attempt and stock hold.variantIds`, `Checkout attempt and stock hold.expiresAt`, `Checkout attempt and stock hold.published`, and `Checkout attempt and stock hold.shopperKind`. Capture the shopper classification from the verified host session when confirming the attempt.
- [x] T011 [US1] Expose the payable review and revalidate confirmation through the owner-bound CMS operations in `packages/core/src/cart.ts` using `specs/001-checkout-reliability/contracts/checkout-quote.md`.
- [ ] T012 [US1] Show the authoritative payable review and price changes before confirmation in `packages/starter/src/routes/checkout.tsx`. Wire the route into the starter through `packages/starter/vite.config.ts` and keep its checkout rendering on the installed plugin's API.

- [x] T051 [US1] Cover confirmation-time guest and account classification derived from the verified host session in `packages/core/tests/cart.test.ts`, including rejection of client-supplied classification. Pair each failing public-operation test with the corresponding change in T010 before starting paid-order settlement.

### Guest order recovery for User Story 1

- [ ] T041 [US1] Add guest recovery acceptance coverage in `packages/core/tests/guest-order-recovery.test.ts` for legacy attempts without classification, uniform requests, guest eligibility, verified email, mail retry and link reissue, expired and concurrent redemption, scoped grants, privacy through CMS reads, and log redaction, using `specs/001-checkout-reliability/contracts/guest-order-recovery.md`.
- [ ] T042 [US1] Copy the attempt’s confirmation-time shopper classification to the paid order and persist the verified Stripe checkout email in `packages/core/src/checkout-settlement.ts` and `packages/core/src/collections/index.ts`. Implement [data-model.md](./data-model.md#order) fields `Order.shopperKind` and `Order.customerEmail`, including trusted email reconciliation without blocking settlement.
- [ ] T043 [US1] Implement private recovery requests and credentials in `packages/core/src/collections/index.ts` and `packages/core/src/guest-order-recovery.ts` using [data-model.md](./data-model.md#recovery-request) fields `Recovery request.orderReference`, `Recovery request.emailDigest`, `Recovery request.createdAt`, and `Recovery request.deliveryState`. Implement [data-model.md](./data-model.md#recovery-link) fields `Recovery link.tokenDigest`, `Recovery link.orderReference`, `Recovery link.requestReference`, `Recovery link.expiresAt`, `Recovery link.redeemedAt`, and `Recovery link.revokedAt`. Implement [data-model.md](./data-model.md#order-read-grant) fields `Order read grant.tokenDigest`, `Order read grant.orderReference`, `Order read grant.issuedAt`, and `Order read grant.expiresAt`. Deny generic CMS reads and writes and use the CMS outbox and injected mail adapter as specified in `specs/001-checkout-reliability/contracts/guest-order-recovery.md`.
- [ ] T044 [US1] Implement uniform recovery request handling, throttling, eligible-recipient lookup, mail delivery and reissue in `packages/core/src/guest-order-recovery.ts` using `specs/001-checkout-reliability/contracts/guest-order-recovery.md`.
- [ ] T045 [US1] Implement atomic single-use redemption and time-limited order-scoped grants in `packages/core/src/guest-order-recovery.ts` using `specs/001-checkout-reliability/contracts/guest-order-recovery.md`, including restricted order views, cache controls, and credential-safe logging.
- [ ] T046 [US1] Wire guest recovery request, confirmation, redemption, and order routes in `packages/starter/src/routes/checkout.recovery.tsx` and companion `packages/starter/src/routes/` files, with host configuration and mail adapter setup documented in `packages/starter/README.md`.

## Phase 4: User Story 2 - Recover a payment confirmation safely (P1)

**Goal** A confirmed attempt starts one Stripe session. Verified outcomes determine private order
status and apply each required effect once, including when delivery is interrupted.

**Independent test** Confirm separate seeded carts in the CMS HTTP/PGlite fixture. Drive verified
success, definitive decline, early delivery, mismatches, interrupted settlement, and duplicate
delivery through the checkout notification handler. Compare the responses with persisted state.

### User Story 2 acceptance scenarios

- [x] T013 [US2] Add the first-delivery success acceptance test in `packages/core/tests/checkout-payment.test.ts` (US2 scenario 5). Confirm and start through CMS HTTP, assert the Session ID was stored, and deliver one matching verified paid `checkout.session.completed`. In PGlite read back one private paid order with the confirmed amount, currency, PaymentIntent ID, immutable confirmed lines and quantities, and one stock decrement per reserved item.
- [x] T014 [US2] Add the definitive decline acceptance test in `packages/core/tests/checkout-payment.test.ts` (US2 scenario 6). Confirm and start a separate checkout through CMS HTTP, assert the Session ID was stored, and deliver a matching verified unpaid `checkout.session.async_payment_failed`. Assert failed shopper status, no paid or fulfillable order, unchanged on-hand count, and a released hold in PGlite. Verify separately that retryable card failure preserves an active hold.
- [ ] T015 [US2] Cover a verified early event before Session persistence in `packages/core/tests/checkout-payment.test.ts`. Assert one `awaiting_session` record, HTTP `503`, and zero settlement effects. Verify recovery through the startup recheck or provider redelivery. Test invalid signatures and mismatched provider, account, reference, amount, and currency. For US2 scenario 7, confirm and start through CMS HTTP, deliver a matching paid Session, and supply linked PaymentIntent evidence that is missing, underpaid, overpaid, or in another currency. Verify the attempt stays unsettled, no paid order or stock effect is persisted in PGlite, and staff receive the correlated diagnostic.
- [x] T016 [US2] Cover interrupted settlement at each durable effect, concurrent duplicate deliveries, distinct Stripe events for the same payment, stale failure after paid, and retry after a lost checkout-start response in `packages/core/tests/checkout-payment.test.ts`. Read back order, effects, and stock to verify one Stripe session and no repeated adjustment.
- [x] T017 [P] [US2] Cover the hosted Stripe adapter boundary in `packages/core/tests/payment-provider.test.ts` with a controlled transport. Verify the stable session idempotency key, accepted minor-unit amount and currency, and signature checks on the original request body.
- [x] T018 [US2] Finish US1 scenario 2 and US2 scenario 4 in `packages/core/tests/checkout-payment.test.ts`. Assert owner and authorized staff status access, pending before a verified outcome, and denied anonymous and other-shopper access through the status operation and CMS `get` and `list`. Exercise generic CMS order mutations with each unauthorized caller and reread the persisted order and revision to confirm both are unchanged.

### User Story 2 implementation scope

- [x] T019 [P] [US2] Extend the hosted provider contract and Stripe adapter in `packages/core/src/payment-provider/types.ts` and `packages/core/src/payment-provider/stripe-provider.ts` to create Checkout Sessions with the accepted amount and a stable idempotency key, normalize verified outcomes from the raw request body, and retrieve the paid Session's linked PaymentIntent under the same Stripe account.
- [ ] T020 [P] [US2] Extend private CMS schemas in `packages/core/src/collections/index.ts`. Implement [data-model.md](./data-model.md#checkout-attempt-and-stock-hold) fields `Checkout attempt and stock hold.stripeAccountId`, `Checkout attempt and stock hold.stripeIdempotencyKey`, `Checkout attempt and stock hold.stripeSessionId`, `Checkout attempt and stock hold.paymentStatus`, `Checkout attempt and stock hold.reservationState`, and `Checkout attempt and stock hold.completedEffects`. Implement [data-model.md](./data-model.md#payment-confirmation) fields `Payment confirmation.published`, `Payment confirmation.stripeAccountId`, `Payment confirmation.stripeEventId`, `Payment confirmation.checkoutAttemptId`, `Payment confirmation.stripeSessionId`, `Payment confirmation.stripePaymentIntentId`, `Payment confirmation.amount`, `Payment confirmation.currency`, `Payment confirmation.outcome`, and `Payment confirmation.processingState`. Implement [data-model.md](./data-model.md#order) fields `Order.published`, `Order.checkoutAttemptId`, `Order.stripePaymentIntentId`, `Order.amount`, `Order.currency`, `Order.paymentStatus`, and `Order.fulfillmentStatus`.
- [ ] T021 [US2] Implement `tancommerceStartCheckout` in `packages/core/src/cart.ts` and recover or start the confirmed attempt's Stripe Session in `packages/core/src/checkout-store.ts`. Save the expected account and stable key before calling Stripe and persist its Session ID before returning the hosted URL. Implement [data-model.md](./data-model.md#checkout-attempt-and-stock-hold) field `Checkout attempt and stock hold.stripeSessionOptions` before the first Session request. Preserve existing merchandise-only holds until expiry and require a new payable confirmation to start payment, per `specs/001-checkout-reliability/contracts/checkout-payment.md`.
- [ ] T022 [US2] Implement the notification intake and recoverable event recording in `packages/core/src/stripe-webhook.ts`. Verify the raw body, deduplicate verified events by account and event ID, and return `503` for a known attempt awaiting its Session ID. Expose the recorded-event processor entry point for provider redelivery and startup rechecks.
- [ ] T023 [US2] Implement the processor and its recoverable effects in `packages/core/src/checkout-settlement.ts`. Require a succeeded linked PaymentIntent with exact `amount_received` and currency before settlement. Keep missing evidence recoverable and record definitive mismatches as ignored without settlement. Emit the staff-visible diagnostic specified in [plan.md](./plan.md#platform-only-checkout-edge-cases). Persist [data-model.md](./data-model.md#order) field `Order.items` from the accepted checkout lines when creating every paid order, including fulfillment exceptions. Record each successful effect with its committed change and release unused stock on definitive payment decline.
- [ ] T024 [US2] Connect the post-save Session reference recheck in `packages/core/src/checkout-store.ts` to the processor from T022–T023. Add `tancommerceGetCheckoutStatus` in `packages/core/src/cart.ts` and wire the webhook and status screen in `packages/starter/src/routes/api.stripe.webhook.ts`, `packages/starter/src/routes/checkout.result.tsx`, and `packages/starter/vite.config.ts`.

### Staff payment recovery for User Story 2

- [ ] T033 [US2] Add CMS HTTP coverage in `packages/core/tests/checkout-recovery.test.ts` for default admin access, explicit host staff grants, denied staff and shopper access, the exact allowlisted list projection, excluded private values, unchanged records on denial, and audited retry outcomes, following `specs/001-checkout-reliability/contracts/checkout-payment.md`.
- [ ] T034 [US2] Implement shared server-side recovery authorization, private recovery listings, and audit records in `packages/core/src/cart.ts` and `packages/core/src/checkout-recovery.ts` using `specs/001-checkout-reliability/contracts/checkout-payment.md`.
- [ ] T047 [US2] Add CMS host interface acceptance coverage in `packages/starter/tests/checkout-recovery.test.ts` for authorized staff listing payment and fulfillment targets, invoking each retry, viewing outcomes, and denial for staff without a grant. Exercise the real registered interfaces and operation boundaries.
- [ ] T048 [US2] Register staff recovery observation and action interfaces in `packages/starter/src/cms.server.ts` and the relevant `packages/starter/src/` admin modules, using the public CMS admin APIs and the operations in `specs/001-checkout-reliability/contracts/checkout-payment.md`. Display the permitted projection and retry outcomes for authorized staff.
- [ ] T035 [US2] Add staff payment replay coverage in `packages/core/tests/checkout-recovery.test.ts` for pending and awaiting-session events, unavailable and mismatched capture evidence, processed and ignored events, interrupted effects, concurrent retries, and recovery after provider delivery stops.
- [ ] T036 [US2] Implement staff replay of recorded verified events in `packages/core/src/checkout-recovery.ts` using the same evidence validation and settlement path in `packages/core/src/checkout-settlement.ts` as provider redelivery, per `specs/001-checkout-reliability/contracts/checkout-payment.md`.

## Phase 5: User Story 3 - Protect the last available unit (P1)

**Goal** One active checkout can hold the last unit, and late verified payments remain accounted for
when stock cannot be fulfilled.

**Independent test** Race two shoppers for one unit, let an initial hold expire, then verify a late
payment after another shopper claims the stock. Inspect stock, attempts, orders, and exceptions.

### User Story 3 acceptance scenarios

- [x] T025 [P] [US3] Extend the last-unit reservation case in `packages/core/tests/cart.test.ts` through the CMS handler and run it with PGlite and with the disposable PostgreSQL option. Assert that only one shopper can hold the unit and that the hold can be reused after expiration.
- [ ] T026 [P] [US3] Add late verified payment after reservation loss in `packages/core/tests/checkout-payment.test.ts` with a second shopper holding the last unit. For US3 scenario 4, confirm and start a multi-variant checkout through CMS HTTP, then lower one variant's stock with the staff session while the hold is still active. After a matching verified payment, assert the private order is paid with a fulfillment exception, the hold is released, and trusted PGlite reads show every variant at its post-edit stock count.
- [x] T027 [US3] Extend the definitive failure test from T014 in `packages/core/tests/checkout-payment.test.ts` to prove a second shopper can reserve released stock immediately and that a duplicate terminal outcome does not release another shopper's hold.

### User Story 3 implementation scope

- [ ] T028 [US3] Apply reservation expiry, release, and verified payment reconciliation inside the same stock-locking boundary in `packages/core/src/checkout-store.ts` and `packages/core/src/checkout-settlement.ts`. Use [data-model.md](./data-model.md#checkout-attempt-and-stock-hold) fields `Checkout attempt and stock hold.expiresAt`, `Checkout attempt and stock hold.variantIds`, and `Checkout attempt and stock hold.quote`. Revalidate all held lines against current on-hand stock before any decrement, including when a staff edit makes an active hold unfulfillable. Release that hold with zero partial decrements.
- [ ] T029 [US3] Persist the fulfillment exception for verified payment when all lines cannot be allocated after expiry or a staff stock reduction in `packages/core/src/checkout-settlement.ts`. Make the stored exception visible through authorized responses in `packages/core/src/cart.ts` and `packages/starter/src/routes/checkout.result.tsx`.

### Fulfillment retry and cancellation for User Story 3

- [ ] T037 [US3] Add fulfillment retry coverage in `packages/core/tests/checkout-recovery.test.ts` for insufficient stock, other active holds, multi-line atomicity, replenishment, concurrent retries, unchanged original payment, and unauthorized callers.
- [ ] T038 [US3] Implement paid-order fulfillment retry in `packages/core/src/checkout-recovery.ts` and `packages/core/src/checkout-settlement.ts`, using the shared stock transaction and retaining the original order and payment. Use the immutable [data-model.md](./data-model.md#order) field `Order.items` persisted by T023 as the allocation source.
- [ ] T039 [US3] Add cancellation coverage in `packages/core/tests/checkout-cancellation.test.ts` for return without cancellation, verified unpaid termination, repeat requests, missing Session reference, timeout, delayed payment, concurrent payment, authorization, and reservation expiry.
- [ ] T040 [US3] Implement the owner-only cancellation operation and Stripe evidence handling in `packages/core/src/cart.ts`, `packages/core/src/checkout-store.ts`, and `packages/core/src/payment-provider/stripe-provider.ts` per `specs/001-checkout-reliability/contracts/checkout-payment.md`. Implement [data-model.md](./data-model.md#checkout-attempt-and-stock-hold) field `Checkout attempt and stock hold.releaseReason`.

- [ ] T049 [US3] Add starter checkout acceptance coverage in `packages/starter/tests/checkout-cancellation.test.ts` for the owning shopper’s explicit cancellation, returned pending, cancelled, and payment-detected statuses, and reopening without releasing the hold.
- [ ] T050 [US3] Wire an explicit owner-only cancellation entry point and its outcome states into `packages/starter/src/routes/checkout.tsx` and `packages/starter/src/routes/checkout.result.tsx`, using the operation in `specs/001-checkout-reliability/contracts/checkout-payment.md`.

## Phase 6: Cross-Cutting Verification

- [x] T030 [P] Document how to run the three baseline tests, read persisted outcomes, and verify the late-payment path in `specs/001-checkout-reliability/quickstart.md`.
- [ ] T031 Run the CMS HTTP and PGlite suites in `packages/core/tests/cart.test.ts`, `packages/core/tests/checkout-payment.test.ts`, `packages/core/tests/checkout-recovery.test.ts`, `packages/core/tests/checkout-cancellation.test.ts`, and `packages/core/tests/guest-order-recovery.test.ts`, `packages/starter/tests/checkout-recovery.test.ts`, and `packages/starter/tests/checkout-cancellation.test.ts`. Repeat stock and retry checks with the disposable PostgreSQL option and run `vp run ready` as defined in `package.json`. Record unverified scenarios in `specs/001-checkout-reliability/quickstart.md`.
- [ ] T032 Verify hosted success and a retryable card failure in Stripe test mode through `packages/starter/src/routes/checkout.tsx` and `packages/starter/src/routes/checkout.result.tsx`. Verify definitive decline with a supported delayed payment method in the test account, or record that external scenario as unverified when unavailable. Confirm the result page agrees with persisted status on refresh and record the outcome in `specs/001-checkout-reliability/quickstart.md`.

## Phase 7: CMS Seam Reconciliation

These tasks reconcile the checkout feature with constitution 1.2.0. They are open acceptance
gates unless marked otherwise; existing completed task markers do not establish these gates.

- [x] T052 Inventory checkout and recovery `defineOp` registrations and explicit agent exposure in `packages/core/src/cart.ts` and `packages/core/src/checkout-recovery-ops.ts`. Record the ten operation names, enabled transports, and allowed/denied actor matrix in [cms-operations.md](./contracts/cms-operations.md) as specified in [CMS integration acceptance details](./spec.md#cms-integration-acceptance-details). Confirm that money-moving, cancellation, and fulfillment actions are not enabled for agents by default and that future explicit grants satisfy the documented policy (FR-012). Upstream references: [operations registry](https://github.com/TanStack/cms/blob/41e86d5baadbfb75f15354a5ce45a790b9bb54e6/docs/mcp/operations-registry.md), [actor model](https://github.com/TanStack/cms/blob/41e86d5baadbfb75f15354a5ce45a790b9bb54e6/docs/architecture/actors.md).
- [ ] T053 Add a shared operation contract suite in `packages/core/tests/checkout-operation-contract.test.ts` using the real CMS HTTP handler and `@tanstack/cms-client`. For every registered checkout and recovery operation and each enabled transport, test valid and invalid input, allowed and denied actors, normalized result data or CMS error code and details, and persisted effects or unchanged state according to [CMS integration acceptance details](./spec.md#cms-integration-acceptance-details). Exercise MCP only for explicitly enabled operations and assert disabled actions are absent from the agent tool registry. Verify inferred inputs and outputs, and fix contract or authorization drift at the registered operation boundary using test-first slices (FR-012, SC-007). The Stripe webhook and guest recovery endpoints retain their dedicated contract tests. Upstream references: [operations registry](https://github.com/TanStack/cms/blob/41e86d5baadbfb75f15354a5ce45a790b9bb54e6/docs/mcp/operations-registry.md), [CMS client](https://github.com/TanStack/cms/blob/41e86d5baadbfb75f15354a5ce45a790b9bb54e6/docs/api/cms-client.md), [headless integration](https://github.com/TanStack/cms/blob/41e86d5baadbfb75f15354a5ce45a790b9bb54e6/starters/headless-api/CMS-INTEGRATION.md).
- [ ] T054 Add an existing-host integration test with host shopper and staff sessions, an existing route and data, and host/CMS migrations. Compare the host route response, shopper and staff sessions, existing records, and migration history before and after integration; apply a host migration and a CMS migration. Verify checkout on supported atomic PostgreSQL storage and the specified `NOT_CONFIGURED` guidance for missing, read-only, non-atomic, and unsupported storage before reservation or provider requests. Document host configuration and supported storage in `packages/starter/README.md` (FR-014, SC-008). Upstream references: [storage](https://github.com/TanStack/cms/blob/41e86d5baadbfb75f15354a5ce45a790b9bb54e6/docs/architecture/storage.md), [routes](https://github.com/TanStack/cms/blob/41e86d5baadbfb75f15354a5ce45a790b9bb54e6/docs/architecture/routes-in-a-package.md), [existing host](https://github.com/TanStack/cms/blob/41e86d5baadbfb75f15354a5ce45a790b9bb54e6/starters/existing-app/CMS-INTEGRATION.md).
- [ ] T055 Verify the mounted recovery screen and registered operations using public CMS UI primitives for CMS admins and explicitly granted staff, including a granted actor without `content.read`; verify denial for other staff, shoppers, and anonymous callers. Document any upstream primitive limitation (FR-013, SC-008). Upstream references: [React UI API](https://github.com/TanStack/cms/blob/41e86d5baadbfb75f15354a5ce45a790b9bb54e6/docs/api/cms-ui-react.md), [authentication](https://github.com/TanStack/cms/blob/41e86d5baadbfb75f15354a5ce45a790b9bb54e6/docs/architecture/authentication.md), [bespoke screens](https://github.com/TanStack/cms/blob/41e86d5baadbfb75f15354a5ce45a790b9bb54e6/starters/contact-cards/CMS-INTEGRATION.md).
- [ ] T056 Document this checkout slice as single-tenant in `packages/core/README.md` and `packages/starter/README.md`; do not claim tenant or seller isolation. Record cross-surface and storage-scope acceptance requirements for future tenant and marketplace work (FR-015). Upstream references: [actor model](https://github.com/TanStack/cms/blob/41e86d5baadbfb75f15354a5ce45a790b9bb54e6/docs/architecture/actors.md), [tenant isolation](https://github.com/TanStack/cms/blob/41e86d5baadbfb75f15354a5ce45a790b9bb54e6/docs/architecture/seams.md), [fleet limitations](https://github.com/TanStack/cms/blob/41e86d5baadbfb75f15354a5ce45a790b9bb54e6/starters/multi-tenant-fleet/CMS-INTEGRATION.md).
- [ ] T057 Document and verify editorial/agent review versus immediate trusted checkout effects, including the effect-specific authorization, attribution, audit, transaction, and idempotency guarantees in [CMS integration acceptance details](./spec.md#cms-integration-acceptance-details). Record the upstream S3/ecommerce documentation discrepancy and evidence for a possible clarification (FR-016). Upstream references: [review queue](https://github.com/TanStack/cms/blob/41e86d5baadbfb75f15354a5ce45a790b9bb54e6/docs/agents/review-queue.md), [governance seam](https://github.com/TanStack/cms/blob/41e86d5baadbfb75f15354a5ce45a790b9bb54e6/docs/architecture/seams.md), [ecommerce integration](https://github.com/TanStack/cms/blob/41e86d5baadbfb75f15354a5ce45a790b9bb54e6/starters/ecommerce-storefront/CMS-INTEGRATION.md).
- [ ] T058 Inventory `tancommerce/catalog` and the pinned upstream public read API; record the current server-engine dependency, any upstream limitation, and a follow-on plan for an edge-safe read entry and bundle test. Do not claim edge support without implementing and passing that future bundle test. This investigation is not a checkout release gate.

## Dependencies & Execution Order

- Setup T001–T002 precedes foundation T003–T004.
- US1 T005–T012 establishes the payable review and durable reservation required by US2.
- US2 T013–T024 uses US1's attempt. T021 and T022 require T019–T020. T023 consumes T022's
  recorded event. T024 connects the T021 Session save to the T022–T023 processing path.
  T018 verifies the order access portion of US1 once the order and status paths are wired.
- US3 T025–T029 uses the reservation and settlement paths from US1 and US2.
  T028–T029 complete the late-payment and second-shopper behavior.
- T033–T036 follow settlement T022–T024. T037–T038 follow T029 and the shared authorization in T034.
  T039–T040 follow Session creation and reservation support. T010 captures shopper classification
  at confirmation and is paired with T051 before T023 and T042. T023 persists order lines before T038. T042–T046 follow
  paid-order settlement, with T042–T043 preceding T044–T045 and T046 integrating those operations.
  T048 follows T034, T036 and T038. T050 follows T040. T047 and T049 exercise the registered interfaces.
- T052 precedes T053. T054–T057 may proceed after the relevant checkout and recovery behavior
  exists; T031 must be rerun after T052–T057 and their changes before checkout is marked ready. T058 is an
  explicitly deferred catalog follow-on, not a checkout release gate.
- T030 can proceed once the test entry points are agreed. T031–T032 follow T033–T051 and cover all three stories and clarified paths.

## Parallel Examples

- Independent review and setup work may proceed in parallel when it does not alter the active
  behavior slice or shared files. Each implementation contributor completes one test-to-green
  cycle before moving to another scenario. Coordinate changes to shared test and source files.

## Implementation Strategy

1. Validate US1 as a review-and-reserve increment with a private cart and server-priced total.
2. Deliver US2 with the ordinary Stripe success and decline paths, then verify the recovery cases.
3. Complete US3 before treating paid checkout as ready for merchants. Verify the last unit across
   connections and the late-payment fulfillment exception.

The plan's Connect parity, mixed-seller transfers, and refund execution are follow-on slices.
Keep the [seller allocation model](./data-model.md#follow-on-seller-allocation) available
for that work. This checklist delivers the current spec's pricing, reservation, and settlement
for the initial Stripe checkout.
