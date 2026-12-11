<!--
Sync Impact Report
- Version change: 1.1.0 → 1.2.0
- Modified principles: I, II, IV, and V: CMS seams, portability, governance, and isolation.
- Added principles: None.
- Added sections: None.
- Removed sections: None.
- Follow-up: TODO(RATIFICATION_DATE) until the maintainer confirms initial adoption.
- Affected workflow: Validate host, transport, UI, isolation, and read-bundle boundaries.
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

Use the upstream starter catalog and the relevant starter implementations as references for
the boundary being changed, including headless operations, existing hosts, bespoke admin, and
tenancy. A starter demonstrates architecture; reusable commerce behavior belongs in packages.
TanCommerce's starter MUST demonstrate composition without being its only implementation.
Host integration MUST preserve the host's identity, routes, data, and migrations and state
any required storage capabilities. Test those boundaries in a real representative host before
claiming compatibility.

Define each operation and validation contract once in the CMS registry. Use inferred CMS
client types where supported. For every enabled transport, test validation, authorization,
errors, and effects against the same contract. Agent and MCP exposure MUST be explicit;
never expose a money-moving action merely to make transports symmetrical.
Custom staff screens MUST use appropriate public CMS UI primitives, preserve host-granted
authorization, and test allowed and denied access. Document missing primitives and consider
upstream contributions.

### II. Keep Definition and Runtime Separate

`tancommerce/definition` MUST load in a build-time CMS configuration without importing
the server engine or server-only dependencies. Collection definitions MUST use CMS shapes.
Commerce operations MUST live in the runtime entry `tancommerce`.

The payment provider registry MUST be exposed from `tancommerce/payment-provider`.
Stripe MUST remain the first-party provider. Companion providers MUST register through
that registry. Transactional mail MUST be injected through `setMailAdapter` so the host
can choose its email service.

Public catalog reads MUST have a separately testable entry boundary. When upstream APIs
support it, that boundary MUST be edge-deployable without the CMS server engine, payment
SDKs, Node-only modules, or other optional server capabilities. Contributors MUST verify the
actual bundle before claiming compatibility and record upstream limitations when blocked.
Optional capabilities MUST be injected or isolated in opt-in entries; missing required
capabilities MUST produce actionable configuration errors.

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

Editorial and agent-proposed content changes MUST follow the applicable CMS governance and
review strategy. Immediate commerce transactions MUST be authorized and attributed and
retain auditability, idempotency, and atomicity where their effects require it. The upstream
ecommerce starter uses direct trusted commits while its general S3 text is broader; document
this distinction and seek upstream clarification instead of claiming unconditional S3 parity.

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

Each feature MUST state whether it supports a single tenant or multiple tenants. Before
claiming multi-tenant support, derive tenant scope from verified server context, enforce it
at every relevant read and write boundary, and test cross-tenant access on every enabled
surface, including generic CMS operations, search, media, and agent tools when enabled.
Seller isolation is a separate commerce authorization requirement and MUST be tested when
marketplace capabilities are implemented.

### VI. Practice Test-Driven Development

Feature and bug-fix work MUST follow the `tdd` skill. Contributors MUST write and run a
failing behavior test before implementing the behavior, then write only enough production
code to make that test pass. Work MUST proceed in vertical slices, one test and its minimal
implementation at a time. Tests MUST exercise behavior through the relevant public interface
and derive expected results from an independent source such as the specification or a worked
example. Refactoring belongs to the review stage after the red-to-green cycle.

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

**Version**: 1.2.0 | **Ratified**: TODO(RATIFICATION_DATE): Record the date maintainers adopt v1.0.0. | **Last Amended**: 2026-12-11
