# Feature Specification: Checkout Reliability

**Feature directory** `001-checkout-reliability`

**Created** 2026-12-10

**Status** Draft

**Input** Define acceptance cases for private cart and order access, early and mismatched payment notifications, interrupted confirmation, and two shoppers competing for the last unit.

## User Scenarios & Testing _(mandatory)_

### User Story 1 - Check out a private cart at the current price (Priority: P1)

A shopper opens their own cart and confirms the current price and currency before payment.

**Why this priority** The shopper must see the authoritative total and retain control of their cart and order.

**Independent Test** Use two shopper sessions and an anonymous session. Change a catalog price after the cart was populated and start checkout from the owning session.

**Acceptance Scenarios**

1. **Given** a variant price changed after it was added to the cart, **when** the shopper opens checkout, **then** checkout shows the updated total and requires confirmation before initiating payment.
2. **Given** a shopper or guest owns a cart and has an order, **when** another shopper or an anonymous caller tries to read or modify those records, **then** the records remain private and unchanged, including through public collection reads.

### User Story 2 - Recover a payment confirmation safely (Priority: P1)

A shopper sees a pending payment until confirmation is verified for their checkout. Staff see one order even when delivery is early, repeated, or interrupted.

**Why this priority** Payment and fulfillment need the same verified outcome when providers and stores retry independently.

**Independent Test** Start one checkout, deliver notifications out of order, interrupt processing at a recorded step, and replay the valid notification twice concurrently.

**Acceptance Scenarios**

1. **Given** the notification arrives before the checkout's provider reference is recorded, **when** it is delivered, **then** the checkout stays pending. Once the reference has been recorded, replaying a matching verified notification completes the checkout.
2. **Given** a signed notification names a different provider, reference, amount, or currency, **when** it is delivered, **then** the intended checkout stays unsettled and its order and stock are unchanged. A later valid delivery can settle it.
3. **Given** a valid notification was recorded and processing stopped after any required order or inventory step, **when** delivery is retried, **then** every unfinished step completes and each completed step has one recorded effect.
4. **Given** payment has not been verified, **when** the shopper returns from the provider or refreshes the result page, **then** they see a pending or definitive failed status based on the store's payment record.

### User Story 3 - Protect the last available unit (Priority: P1)

Two shoppers try to check out the last unit. A shopper whose payment arrives after stock was released can see that their order needs resolution, and staff can act on it.

**Why this priority** The store must account for a customer's payment and fulfill only stock it can supply.

**Independent Test** Run two checkouts simultaneously against one available unit. Repeat with an expired first checkout whose payment arrives after the second shopper has claimed the unit.

**Acceptance Scenarios**

1. **Given** one unit remains, **when** two shoppers try to reserve it concurrently, **then** at most one checkout holds the unit and can create a fulfillable order for it.
2. **Given** the first reservation expired and a second shopper claimed the unit, **when** the first shopper's verified payment arrives, **then** the first checkout records the payment and exposes an exception for resolution without promising fulfillment or reducing inventory below zero.
3. **Given** a failed or expired checkout held a unit, **when** that reservation is released, **then** the unit becomes available to the next shopper unless another valid checkout already holds it.

### Edge Cases

- Reprocessing an invalid signature has zero order or inventory effects.
- A verified notification delivered again after successful completion leaves order and inventory totals unchanged.
- A browser retry after a connection loss resumes the same unresolved checkout instead of starting another payment attempt.

## Requirements _(mandatory)_

### Functional Requirements

- **FR-001** The store MUST authorize private cart and order access for the owning shopper or an authorized staff member. Anonymous commerce reads MUST be limited to published catalog data.
- **FR-002** Checkout MUST use server-authoritative prices and currency and present any changes to the shopper for confirmation before initiating payment.
- **FR-003** The store MUST verify a provider notification before using it to change payment state and match the verified provider, checkout reference, amount, and currency to the original checkout.
- **FR-004** Incomplete confirmation MUST remain recoverable. A valid retry MUST finish outstanding work even when the notification was already recorded. Completed effects MUST be applied only once under repeated or concurrent delivery.
- **FR-005** Cart, checkout, and refund writes MUST run as trusted commerce operations that bypass editorial review. The completion page MUST derive payment status from the store's verified payment record.
- **FR-006** The store MUST allocate each available unit to at most one active checkout and release unused reservations on definitive failure or expiration.
- **FR-007** The store MUST record a verified payment that arrives after its reservation is lost. If the item can no longer be allocated, the store MUST expose a fulfillment exception to staff and a corresponding status to the shopper.

### Key Entities

- **Cart** Owned collection of quantities and selected variants.
- **Checkout attempt** The confirmed prices, currency, provider, provider reference, and checkout state for one attempt.
- **Payment confirmation** A verified provider report that can be matched to a checkout attempt and retried.
- **Stock reservation** A temporary claim on inventory for an active checkout.
- **Order** The private record of a shopper's purchase, with payment and fulfillment statuses.

## Success Criteria _(mandatory)_

### Measurable Outcomes

- **SC-001** In the cross-shopper and anonymous access scenarios, zero private cart or order records are returned or changed.
- **SC-002** An early valid notification or interrupted confirmation followed by two concurrent retries yields one settled order and one inventory adjustment per reserved item.
- **SC-003** In each mismatched-payment scenario, zero orders settle and reserved stock is unchanged until a matching payment or a definitive checkout outcome arrives.
- **SC-004** In each simultaneous last-unit scenario, at most one order can be fulfilled, inventory stays non-negative, and every verified payment has a recorded state.

## Assumptions

- The initial checkout provider is Stripe. Companion providers fall outside this specification.
- The host supplies shopper identity. A server-verified guest session can own a cart without a CMS staff account.
- The store supports one currency per checkout. Currency conversion, subscription renewal, and refund execution are outside this feature.
