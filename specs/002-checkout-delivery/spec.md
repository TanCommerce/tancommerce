# Feature Specification: Fresh Storefront Checkout Delivery

**Feature Branch**: `002-checkout-delivery` (spec directory; work remains on the current branch)
**Created**: 2026-12-11
**Status**: Draft
**Input**: Deliver and verify the existing reliable checkout in a freshly generated storefront, without implying a package release.

## Clarifications

### Session 2026-12-11

- Inherited from the [checkout reliability spec](../001-checkout-reliability/spec.md): authorized staff may access only the records and actions granted by the host; shopper ownership alone never grants staff recovery or retry authority.
- Guest recovery applies to a paid order, sends a time-limited single-use link to the verified checkout email, and must not reveal whether an eligible order exists. The resulting grant covers only that order.
- A verified late payment must be recorded even when stock can no longer be allocated; an unfulfillable payment creates a staff-visible exception rather than promising fulfillment or overselling. Returning from an unpaid session alone does not release stock.

## User Scenarios & Testing

### User Story 1 - Generate a checkout-capable storefront (Priority: P1)

A developer generates a storefront from the current build, supplies its required configuration and runs it independently of the monorepo. A shopper can add a published product, review an authoritative price, confirm the purchase and reach hosted payment.

**Independent test**: build local release artifacts, create a fresh project in an isolated directory, install the exact local package artifact and exercise checkout through its public application surfaces.

**Acceptance scenarios**:

1. Given a fresh generated project and documented prerequisites, when the developer configures checkout and starts it, catalog, cart, review and checkout routes are available.
2. Given a price or availability change after review, confirmation rejects the stale review and payment does not start until a fresh review is accepted.
3. Given competing shoppers for the final item, at most one active reservation succeeds.
4. Given a retry for the same confirmed attempt, the same payment session is reused while its reservation remains valid.

### User Story 2 - Protect shoppers and complete provider outcomes (Priority: P2)

The generated application protects each shopper's cart and order and handles confirmed, failed and interrupted payment outcomes without duplicating stock or payment effects.

**Independent test**: exercise two shopper identities and an anonymous caller, signed provider events, duplicate delivery and interruption recovery against the generated app's enabled public surfaces.

**Acceptance scenarios**:

1. Another shopper or anonymous caller cannot read or modify a private cart or order, including through generic CMS operations. Authorized staff retain only their host-granted access.
2. Duplicate, out-of-order or interrupted verified events converge without applying an order or inventory effect twice; invalid signatures have no effect.
3. Guest recovery delivery and redemption are demonstrated with captured mail, single-use, expiry, ownership and non-enumeration checks.
4. Stripe test-mode hosted checkout and webhook outcomes are verified when accessible test credentials are available; otherwise the gap is reported precisely.

### User Story 3 - Understand delivery and compatibility (Priority: P3)

A developer can tell which package artifact powers the generated app, what secrets and storage it requires, and which behaviors are verified before deciding to deploy.

**Independent test**: follow the documented fresh-install and configuration guide without a monorepo checkout and verify artifact identity, checks and failure messages.

**Acceptance scenarios**:

1. The generated app reports missing server configuration clearly without exposing secrets to clients or CMS documents.
2. Local artifact validation and the existing published-alpha catalog smoke are distinguished; neither implies a new package has been published.
3. A representative existing host retains its identity, routes and data when composing checkout.

### Edge Cases

- Expired reservations, abandoned attempts, replays after expiry and payment success arriving after interruption.
- Price or stock changes after confirmation; browser-supplied amounts never determine the charge.
- Lost guest token, expired recovery token, invalid webhook signatures and duplicate or reordered provider events.
- Missing mail, storage, shopper authentication or Stripe configuration; actionable failures without leaking secrets.
- Existing host routes, data and migrations remain intact; unsupported multi-tenant and seller semantics are not implied.

## Requirements

### Functional Requirements

- **FR-001**: The generator MUST deliver all files and dependencies necessary for checkout using a clearly identified compatible package artifact.
- **FR-002**: A fresh independent installation MUST expose catalog, cart, review, confirmation and hosted payment flows with server-authoritative pricing and inventory.
- **FR-003**: Confirmation MUST reject stale reviews and atomically reserve stock before payment; retries MUST reuse the same eligible payment session.
- **FR-004**: Cart and order access MUST be scoped to the server-verified owning shopper, an authorized staff member, or a valid order-specific guest recovery grant, as applicable, across all enabled public and generic CMS interfaces.
- **FR-005**: Verified provider outcomes MUST be durable, idempotent and recoverable after interruption; invalid signatures MUST have no effects.
- **FR-006**: Guest recovery MUST deliver a scoped, expiring, single-use link to the verified checkout email for an eligible paid order; its request response MUST NOT reveal eligibility, and delivery failures MUST remain observable.
- **FR-007**: Required configuration, storage capabilities, artifact identity and verified limitations MUST be documented with safe failure behavior.
- **FR-008**: Validation MUST distinguish a locally packed candidate from the published alpha and MUST NOT publish or change a release.
- **FR-009**: A representative existing host MUST retain its identity, routes, data and migrations and preserve the definition/runtime boundary.
- **FR-010**: Checkout claims MUST distinguish test-provider simulation from real Stripe test-mode and mail delivery evidence.

### Key Entities

- **Generated storefront**: independent application with an identified core artifact, routes, configuration and storage.
- **Shopper session and cart**: server-verified owner and their private selection of products.
- **Review and reservation**: an authoritative price snapshot and a time-bounded claim on inventory.
- **Payment attempt and order**: idempotent provider interaction and its durable result.
- **Recovery link**: expiring, scoped authority to resume an eligible guest journey.

## Success Criteria

### Measurable Outcomes

- **SC-001**: One clean generated application installs with the exact locally built artifact and no monorepo imports; a shopper completes checkout and obtains one settled order using a verified simulated or real provider outcome. Identify which provider was used.
- **SC-002**: In the last-unit concurrency scenario, exactly one of two valid competing confirmations obtains the available unit.
- **SC-003**: All tested cross-shopper and anonymous attempts to access private checkout records are denied on every enabled surface.
- **SC-004**: Replayed and interrupted provider-event scenarios produce one intended order and stock effect, with no effects from invalid signatures.
- **SC-005**: A delivered recovery link grants access only to its paid order, at most one of two concurrent redemptions succeeds, and expired, reused or out-of-scope links expose no order. Recovery requests do not reveal eligibility.
- **SC-006**: The validation record identifies each simulated and real-provider scenario and outstanding verification; no release is represented as published.

## Assumptions

- This slice supports the existing single-tenant, platform-payment checkout; marketplace support is separately specified.
- The existing published alpha remains catalog-focused until a separately authorized release.
- Local candidate artifacts and deterministic provider fixtures establish integration behavior without publishing; real Stripe test-mode verification is a separate evidence gate.
