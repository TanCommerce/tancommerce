<!--
Sync Impact Report
- Version change: Unversioned scaffold → 1.0.0 draft
- Modified principles: Initial draft of five project principles. Review clarified upstream reuse
  and contribution (I), payment retry recovery (IV), and shopper authorization (V).
- Added sections: Technical Constraints and Development Workflow. Populated Governance.
- Removed sections: None.
- Follow-up: TODO(RATIFICATION_DATE) until the maintainer confirms initial adoption.
-->

# TanCommerce Constitution

## Core Principles

### I. Extend TanStack CMS Through Public APIs

TanCommerce MUST implement commerce workflows through TanStack CMS's public collection,
operation, storage, media, routing, and admin APIs. Contributors MUST use the upstream
ecommerce starter as the reference for CMS integration and verify its behavior in code and
tests before reusing a pattern. TanCommerce owns reusable commerce behavior, including cart
ownership, pricing, checkout, inventory, and orders. The host retains control of storage,
shopper authentication, and route placement.

Shared CMS fixes and starter improvements belong upstream when they serve CMS users
independently of TanCommerce. Before proposing a change, contributors MUST check upstream
documentation, issues, and open or draft pull requests for overlap. Each proposal MUST include
evidence of the CMS behavior it improves.

### II. Keep Definition and Runtime Separate

`tancommerce/definition` MUST load in a build-time CMS configuration without importing
the server engine or server-only dependencies. Collection definitions MUST use CMS shapes.
Commerce operations MUST live in the runtime entry `tancommerce`.

The payment provider registry MUST be exposed from `tancommerce/payment-provider`.
Stripe MUST remain the first-party provider. Companion providers MUST register through
that registry. Transactional mail MUST be injected through `setMailAdapter` so the host
can choose its email service.

### III. Keep Price and Currency Server-Authoritative

Money MUST be represented as a currency and an integer amount in minor units.
Arithmetic MUST reject mixed currencies. Checkout MUST obtain current prices from
authoritative server data and recalculate totals before charging. Client-supplied
amounts MUST NOT determine what a shopper pays. Currency conversion is outside the
current product contract.

### IV. Verify and Deduplicate Payment Effects

Cart, checkout, and refund writes MUST use trusted server operations. Money-moving
operations MUST use the CMS's runtime `defineOp` interface. These writes MUST NOT
enter the agent review queue.

Payment webhooks MUST verify the signature against the raw request body before
persisting provider events or applying side effects. Event persistence MUST be idempotent.
If processing stops after an event is saved, a retry MUST complete any remaining effects.
Repeated or concurrent deliveries MUST apply each required order, payment, and inventory
effect only once. Verification MUST cover interrupted processing and concurrent delivery.
Stripe secrets MUST come from server environment configuration and MUST NOT be stored
in CMS documents.

### V. Separate Staff and Shopper Access

The host MUST manage shopper identity independently of CMS staff sessions. Private cart and
order operations MUST authorize the shopper's access to the relevant record on the server.
The host MAY support guest checkout through a server-verified guest session with access limited
to the records it owns.

Cart, order, and customer records MUST be private. Anonymous commerce reads MUST expose only
published catalog data. Changes to publication or access behavior MUST verify that the actual
CMS read paths, including public `get` and `list`, keep private commerce records inaccessible
to anonymous callers.

## Technical Constraints

- The public plugin package MUST be named `tancommerce`. Companion packages MUST use
  the `@tancommerce/*` scope.
- The workspace MUST use Vite+ (`vp`) and pnpm. GitTech bootstrap or worktree tooling
  requires an explicit maintainer request.
- CMS compatibility work MUST check current upstream `main` and record the exact
  tested revision so development and CI can reproduce the result.

## Development Workflow

1. Read [RESUME.md](../../RESUME.md) before starting a phase. Use the upstream
   integration and contribution rules to decide where the work belongs.
2. Verify changed behavior through its normal entry point. Changes to CMS wiring
   MUST be exercised in a real host app. Changes to checkout, payment, inventory,
   or access MUST cover the relevant failure and retry behavior.
3. Run `vp run ready` before marking implementation work ready. Record the checks
   run and any required verification still outstanding.

## Governance

The constitution governs specifications, implementation plans, and reviews.
A proposed amendment MUST identify the changed rules, the reason for the change,
and any affected workflow or migration. A maintainer MUST approve amendments.
Reviewers MUST verify compliance with the applicable principles before marking
an implementation ready.

Constitution versions follow semantic versioning. Use a major increment for
incompatible rule changes or removals, a minor increment for new or materially
expanded rules, and a patch increment for clarifications that preserve behavior.
Preserve the original ratification date and record the date of each amendment.

**Version**: 1.0.0 | **Ratified**: TODO(RATIFICATION_DATE): Record the date maintainers adopt v1.0.0. | **Last Amended**: 2026-12-10
