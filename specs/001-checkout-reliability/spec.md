# Feature Specification: Checkout Reliability

**Feature directory** `001-checkout-reliability`

**Created** 2026-12-10

**Status** Draft

**Input** Define acceptance cases for private cart and order access, early and mismatched payment notifications, interrupted confirmation, and two shoppers competing for the last unit.

## Clarifications

### Session 2026-12-11

- Q: What should staff be able to do in TanCommerce when a shopper has paid but the store doesn’t have enough stock to fulfill the order? → A: Authorized staff can retry fulfillment after stock becomes available. TanCommerce checks every item before allocating stock.
- Q: How should TanCommerce recover a recorded Stripe payment event that is still pending after Stripe stops retrying? → A: Authorized staff can retry the recorded event from TanCommerce using the same payment checks as the first attempt.
- Q: Which staff should be allowed to retry payment processing or fulfillment in TanCommerce? → A: CMS admins by default. The host can explicitly grant retry access to other staff.
- Q: If a shopper leaves Stripe Checkout before paying, when should TanCommerce release their stock reservation? → A: Simply returning keeps the hold. The shopper can explicitly cancel, and stock is released once Stripe confirms the checkout ended unpaid and can no longer complete.
- Q: How should a guest regain access to a paid order after losing the browser session they used at checkout? → A: TanCommerce sends a time-limited, single-use recovery link to the email address recorded at checkout.

## User Scenarios & Testing _(mandatory)_

### User Story 1 - Check out a private cart at the current price (Priority: P1)

A shopper opens their own cart and confirms the current price and currency before payment.

**Why this priority** The shopper must see the authoritative total and retain control of their cart and order.

**Independent Test** Use two shopper sessions and an anonymous session. Verify a shopper cannot save a catalog price change through the CMS. Change the price as staff after the cart was populated and start checkout from the owning session.

**Acceptance Scenarios**

1. **Given** a variant price changed after it was added to the cart, **when** the shopper opens checkout, **then** checkout shows the updated total and requires confirmation before initiating payment.
2. **Given** a shopper or guest owns a cart and has an order, **when** another shopper or an anonymous caller tries to read or modify those records, **then** the records remain private and unchanged. The CMS denies a generic order mutation. A trusted reread confirms the stored order and revision are unchanged.
3. **Given** a signed-in shopper without a CMS staff session and a published product variant, **when** the shopper attempts to save and publish a price change through the CMS, **then** the CMS denies the request and the stored price remains unchanged.
4. **Given** the shopper reviewed a valid shipping method that has since become unavailable, **when** they submit that review while another method costs the same, **then** checkout requires a new valid selection and fresh confirmation. It creates no reservation or payment session from the old review.
5. **Given** a guest loses the browser session associated with a paid order, **when** they request recovery and redeem the unexpired link sent to the email address recorded at checkout, **then** they regain access only to that order. An expired or previously redeemed link grants no access.

### User Story 2 - Recover a payment confirmation safely (Priority: P1)

A shopper sees a pending payment until confirmation is verified for their checkout. Staff see one order even when delivery is early, repeated, or interrupted.

**Why this priority** Payment and fulfillment need the same verified outcome when providers and stores retry independently.

**Independent Test** Use separate checkouts for successful payment and definitive decline. Verify the stored order, payment status, and stock effects. In a separate checkout, deliver notifications out of order, interrupt processing at a recorded step, and replay the valid notification twice concurrently.

**Acceptance Scenarios**

1. **Given** a verified notification arrives before the checkout's Session ID is recorded, **when** it is delivered, **then** the handler records it once, returns a retryable response, and keeps the checkout pending. After session startup saves the matching reference, its recheck or a provider redelivery completes the checkout.
2. **Given** a signed notification names a different provider, reference, amount, or currency, **when** it is delivered, **then** the intended checkout stays unsettled and its order and stock are unchanged. A later valid delivery can settle it.
3. **Given** a valid notification was recorded and processing stopped after any required order or inventory step, **when** delivery is retried, **then** every unfinished step completes and each completed step has one recorded effect.
4. **Given** payment has not been verified, **when** the shopper returns from the provider or refreshes the result page, **then** they see a pending or definitive failed status based on the store's payment record.
5. **Given** the shopper has confirmed the current total, stock is held, and hosted checkout has stored the Stripe Session ID, **when** a matching verified paid outcome is processed on the first delivery, **then** one private paid order is persisted with the confirmed amount, currency, and verified payment reference. Inventory is reduced once by the purchased quantity for each reserved item.
6. **Given** an unpaid checkout holds stock and has a recorded Stripe Session ID, **when** the store receives a matching verified terminal decline as defined in the [payment contract](./contracts/checkout-payment.md#verified-stripe-outcomes), **then** the shopper sees a failed status, no paid or fulfillable order exists, the on-hand stock count is unchanged, and the reservation is released.
7. **Given** a verified paid Session matches the stored Session ID, amount, and currency, **when** the linked PaymentIntent's actual received amount or currency is missing or differs from the accepted total, **then** the attempt stays unsettled, no paid order or stock decrement occurs, and staff can see a reconciliation diagnostic.
8. **Given** a verified Stripe payment event remains pending after Stripe stops retrying, **when** authorized staff retry it from TanCommerce after resolving the underlying issue, **then** TanCommerce checks the payment evidence again and completes any outstanding effects once if those checks pass.

### User Story 3 - Protect the last available unit (Priority: P1)

Two shoppers try to check out the last unit. A shopper whose payment arrives after stock was released can see that their order needs resolution, and authorized staff can retry fulfillment after stock becomes available.

**Why this priority** The store must account for a customer's payment and fulfill only stock it can supply.

**Independent Test** Run two checkouts simultaneously against one available unit. Repeat with an expired first checkout whose payment arrives after the second shopper has claimed the unit. Retry a paid fulfillment exception with insufficient stock, then replenish all required stock and retry twice concurrently.

**Acceptance Scenarios**

1. **Given** one unit remains, **when** two shoppers try to reserve it concurrently, **then** at most one checkout holds the unit and can create a fulfillable order for it.
2. **Given** the first reservation expired and a second shopper claimed the unit, **when** the first shopper's verified payment arrives, **then** the first checkout records the payment and exposes an exception for resolution without promising fulfillment or reducing inventory below zero.
3. **Given** a failed or expired checkout held a unit, **when** that reservation is released, **then** the unit becomes available to the next shopper unless another valid checkout already holds it.
4. **Given** a checkout has an active hold on multiple items and staff reduce one variant's on-hand stock below its held quantity, **when** a matching verified payment arrives, **then** the payment is recorded and the private order requires fulfillment resolution. The checkout releases its unusable hold, consumes no reserved stock, and applies zero decrements across all order lines.
5. **Given** a paid order has a fulfillment exception, **when** authorized staff retry fulfillment, **then** TanCommerce checks all order lines while honoring other active reservations. If any line is unavailable, the exception remains and inventory is unchanged. If all lines are available, TanCommerce allocates stock and marks the same order ready for fulfillment.
6. **Given** a shopper returns from an unpaid Stripe Checkout session, **when** they reopen checkout or explicitly cancel it, **then** reopening preserves the hold, and cancellation releases it only after Stripe confirms the session ended unpaid and can no longer complete. If Stripe confirms payment, TanCommerce follows the verified payment flow. If the outcome remains uncertain, cancellation leaves the hold subject to its normal expiry.

### Edge Cases

- Reprocessing an invalid signature has zero order or inventory effects.
- A retryable payment attempt failure leaves the checkout unsettled and does not release the hold before its normal expiry.
- A verified notification delivered again after successful completion leaves order and inventory totals unchanged.
- A browser retry after a connection loss resumes the same unresolved checkout instead of starting another payment attempt.
- An attempt to retry payment processing or fulfillment by a caller without the staff retry permission is denied and leaves the payment event, order, reservations, and inventory unchanged.

## Requirements _(mandatory)_

### Functional Requirements

- **FR-001** The store MUST authorize private cart and order access for the owning shopper or an authorized staff member. A valid guest recovery grant authorizes the guest to read the paid order covered by FR-011. Anonymous commerce reads MUST be limited to published catalog data.
- **FR-002** Checkout MUST present server-authoritative prices, configured adjustments, currency, and payable amount for confirmation before initiating payment. A changed price, quoted adjustment, or cart revision MUST require fresh confirmation, even when the payable amount is unchanged. For configured shipping, checkout MUST revalidate the selected method's identity and availability and require a fresh selection and confirmation if it is no longer offered.
- **FR-003** The store MUST verify a provider notification before using it to change payment state and match the verified provider, checkout reference, amount, and currency to the original checkout. Stripe settlement MUST also match the linked succeeded PaymentIntent's `amount_received` and currency to the accepted payable amount and currency. Missing or mismatched capture evidence MUST keep the checkout unsettled and be visible to staff for reconciliation.
- **FR-004** Incomplete confirmation MUST remain recoverable. Authorized staff MUST be able to retry a recorded, verified Stripe event that remains pending without relying on a new Stripe delivery. Staff retries MUST use the same payment evidence checks and settlement path as Stripe redelivery. A valid retry MUST finish outstanding work even when the notification was already recorded. Completed effects MUST be applied only once under repeated or concurrent delivery.
- **FR-005** Cart and checkout writes MUST run as trusted commerce operations that bypass editorial review. Future refund execution MUST follow the same trusted-operation rule. The completion page MUST derive payment status from the store's verified payment record.
- **FR-006** The store MUST allocate each available unit to at most one active checkout and release unused reservations on definitive failure, expiration, or verified shopper cancellation.
- **FR-007** The store MUST record a verified payment that arrives after its reservation is lost or can no longer be fulfilled, including after a staff stock adjustment. If every line cannot be allocated atomically, the store MUST apply zero inventory decrements for that settlement and expose a fulfillment exception to staff and a corresponding status to the shopper.
- **FR-008** Authorized staff MUST be able to retry fulfillment of a paid order with a fulfillment exception. The retry MUST check all order lines against stock available after accounting for other active reservations and allocate all lines atomically. An unsuccessful retry MUST leave the exception and inventory unchanged. Repeated or concurrent retries MUST preserve the original order and verified payment and allocate each line at most once.
- **FR-009** TanCommerce MUST authorize staff payment-processing and fulfillment retries on the server. CMS admins MUST have retry access by default. Other staff MUST have an explicit grant from the host. Shopper ownership and read access alone MUST NOT grant either retry action.
- **FR-010** The owning shopper MUST be able to explicitly cancel an unpaid Stripe Checkout session. Returning from Stripe MUST preserve the reservation. Cancellation MUST release stock only after Stripe verifies the session ended unpaid and can no longer complete. Repeated cancellation MUST release the reservation at most once and MUST preserve verified paid outcomes.
- **FR-011** TanCommerce MUST let a guest recover access to a paid order by sending a time-limited, single-use link to the email address recorded at checkout. Redemption MUST grant access only to that order, count as the guest's verified authorization for that order, and succeed at most once even on concurrent submissions. Recovery requests MUST return the same outward response whether or not the submitted details match an eligible order.

### CMS integration requirements

- **FR-012** Registered checkout and staff-recovery operations MUST use the CMS operation registry
  as their contract. For each registered operation, its enabled HTTP, typed-client, and agent
  surfaces MUST apply equivalent input validation, authorization, errors, and effects. Agent or
  MCP exposure MUST be explicitly enabled per operation; payment, cancellation, and fulfillment
  actions MUST NOT be enabled solely for transport parity. The raw-body Stripe webhook and guest
  recovery HTTP endpoints retain their dedicated contracts and MUST enforce their own signature or
  credential validation, authorization, and privacy protections.
- **FR-013** Staff recovery MUST use appropriate public CMS UI primitives without denying an
  otherwise authorized host-granted staff member. Shopper, anonymous, and denied staff callers
  MUST remain unable to access recovery data or invoke retry actions.
- **FR-014** Checkout integration MUST preserve a representative host's shopper and staff
  sessions, routes, existing data, and migrations. Its storage requirements and configuration
  failures MUST be explicit and actionable.
- **FR-015** This checkout slice is single-tenant. It MUST NOT be advertised as multi-tenant
  until tenant scope is derived and enforced at every relevant read and write boundary and
  cross-tenant isolation is tested across all enabled surfaces. Seller isolation and marketplace
  allocation remain separate follow-on work.
- **FR-016** Editorial and agent-proposed content changes MUST follow the applicable CMS review
  strategy. Trusted commerce transactions MAY commit immediately with server authorization,
  attribution, auditability, idempotency, and atomicity appropriate to each effect.

### CMS integration acceptance details

- **Operation scope and equivalence.** The shared contract covers `tancommerceGetCart`,
  `tancommerceSetCartItem`, `tancommerceGetCheckoutQuote`, `tancommerceConfirmCheckout`,
  `tancommerceStartCheckout`, `tancommerceGetCheckoutStatus`, `tancommerceCancelCheckout`,
  `tancommerceListCheckoutRecovery`, `tancommerceRetryPaymentConfirmation`, and
  `tancommerceRetryFulfillment` when registered. For the same operation, input, actor, and
  initial state, enabled surfaces MUST accept or reject the same input, enforce the same
  authorization, return equivalent result data or structured CMS error code and details, and
  produce the same persisted effects. Transport envelopes and protocol-specific status codes
  MAY differ. Denied or invalid calls MUST leave the relevant persisted records unchanged.
  Dedicated webhook and guest-recovery endpoints follow their linked contracts, not the registry
  parity requirement.
- **Agent policy.** Operations are not agent tools unless the host explicitly enables an
  operation for that purpose. Before enabling a money-moving, cancellation, or fulfillment
  action, the host MUST explicitly authorize that action for a named agent and document its
  permissions, actor attribution, and audit expectations. Enabling an agent surface MUST NOT
  weaken server-side authorization or payment evidence requirements. In this checkout slice,
  no such action is enabled for agents by default.
- **Staff grant.** A host's explicit recovery grant authorizes the recovery listing and retry
  actions for that staff member even without the general `content.read` permission; it grants
  no unrelated content permission. CMS admins have the same recovery access by default.
- **Storage and configuration.** The current supported checkout store is a writable CMS
  PostgreSQL adapter with atomic transactions and cross-connection document locking; PGlite
  may be used for local development and tests. Missing, read-only, non-atomic, or unsupported
  storage MUST fail before a reservation or payment request. Return a `NOT_CONFIGURED` error
  identifying the missing capability and a supported adapter or configuration action; it MUST
  not expose secrets. Once the host supplies a supported adapter, checkout can be retried.
- **Transaction evidence.** A confirmed review and its complete stock hold commit atomically.
  Settlement, each stock allocation or release, and their durable effect markers commit
  together within their respective stock transaction. Stripe session creation uses the stable
  attempt key; webhook recording deduplicates provider events; repeated or concurrent settlement,
  cancellation, and staff retry MUST NOT duplicate effects. Record the responsible shopper,
  staff actor, or named trusted system actor and correlate it with the attempt or event. Record
  staff retry actor, action, target, and outcome in the CMS audit trail. Read-only operations
  do not require a transaction or mutation idempotency marker.
- **Host compatibility evidence.** A representative host retains an existing route response,
  existing authenticated shopper and staff sessions, pre-existing database records, and its
  migration history after CMS installation and checkout. A new CMS migration and a host migration
  both apply without removing or changing the other's records. These checks MUST use the host's
  configured identity, route tree, and database rather than only the standalone starter.

### Key Entities

- **Cart** Owned collection of quantities and selected variants.
- **Checkout attempt** The confirmed prices, currency, provider, provider reference, and checkout state for one attempt.
- **Payment confirmation** A verified provider report that can be matched to a checkout attempt and retried.
- **Stock reservation** A temporary claim on inventory for an active checkout.
- **Order** The private record of a shopper's purchase, with payment and fulfillment statuses.

## Success Criteria _(mandatory)_

### Measurable Outcomes

- **SC-001** In the cross-shopper and anonymous access scenarios, zero private cart or order records are returned or changed.
- **SC-002** An early valid notification or interrupted confirmation followed by two concurrent retries yields one settled order and one inventory adjustment per reserved item. After Stripe stops retrying, an authorized staff retry of a recorded pending event with matching payment evidence yields the same outcome.
- **SC-003** In each mismatched-payment scenario, including a matching Session with incomplete or mismatched capture evidence, zero orders settle and reserved stock is unchanged until a matching payment or a definitive checkout outcome arrives.
- **SC-004** In each simultaneous last-unit scenario, at most one order can be fulfilled, inventory stays non-negative, and every verified payment has a recorded state. When a staff stock reduction leaves an active hold unfulfillable, settlement records the payment and applies zero inventory decrements across the order.
- **SC-005** A staff retry with insufficient stock changes zero inventory counts. After replenishment, two concurrent retries leave one ready order, one verified payment, and one inventory decrement per order line.
- **SC-006** A valid recovery link grants access to exactly one paid guest order. At most one of two concurrent redemptions succeeds. Expired or previously redeemed links expose zero order records, and recovery request responses do not reveal whether an eligible order exists.

- **SC-007** For every registered checkout and recovery operation, its enabled transports produce equivalent
  validation, authorization, errors, and persisted effects for allowed and denied cases.
  Agent-disabled actions are unavailable as agent tools.
- **SC-008** A representative existing host retains its sessions, routes, data, and migrations
  while an authorized checkout succeeds and an unsupported storage configuration fails with an
  actionable error. Authorized and denied staff recovery access is checked through the mounted UI
  and operation boundaries.

## Assumptions

- The initial checkout uses platform-owned sales and Stripe. Connect, seller allocation, and companion providers fall outside this specification.
- The host supplies shopper identity. A server-verified guest session can own a cart without a CMS staff account.
- The store supports one currency per checkout. Currency conversion, subscription renewal, and refund execution are outside this feature.
