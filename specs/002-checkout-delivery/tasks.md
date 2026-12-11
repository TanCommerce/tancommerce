# Tasks: Fresh Storefront Checkout Delivery

## Phase 1: Setup

- [x] T001 Record the source-backed capability and open-PR inventory in `specs/parity-roadmap.md`.
- [x] T002 Specify the first checkout delivery slice in `specs/002-checkout-delivery/spec.md`, `plan.md`, `research.md`, `data-model.md`, `contracts/checkout-delivery.md` and `quickstart.md`.
- [x] T003 Confirm the artifact workflow and public CMS seam coverage against `specs/002-checkout-delivery/plan.md`; run consistency analysis before implementation.

## Phase 2: Foundational artifact path

- [x] T004 Add a failing generator behavior test in `packages/create/tests/` proving that a fresh project can prepare the CMS from an explicitly selected local packed core candidate while retaining the registry-alpha path.
- [x] T005 Implement the smallest candidate artifact and preparation change in `packages/create/scripts/prepare-cms.mjs` and relevant generator files to pass T004; verify exact artifact identity and reject invalid input.
- [x] T006 Add a fresh-project artifact integration check in `packages/create/scripts/` that uses no workspace links and distinguishes candidate from registry-alpha output.

## Phase 3: User Story 1 — Checkout journey

**Goal**: a generated candidate project exposes the existing server-priced, reserved hosted-checkout flow.
**Independent test**: fresh candidate project creates a cart, reviews, confirms and initiates payment; stale review and last-unit contention fail safely.

- [x] T007 [US1] Add a failing generated-project behavior test for the checkout routes and configuration in `packages/create/tests/`.
- [x] T008 [US1] Include the required starter files, definition, runtime, routes and environment example in `packages/create/scripts/build-template.mjs` to pass T007 without changing the alpha catalog path.
- [x] T009 [US1] Add and pass a generated-app cart, pricing, stale-review, reservation-concurrency and idempotent session test through its public routes in `packages/create/scripts/` or `packages/create/tests/`.

## Phase 4: User Story 2 — Privacy and payment outcomes

**Goal**: ownership and payment settlement remain correct in the generated application.
**Independent test**: two shoppers, anonymous CMS calls, replayed and invalid signed events, interruption and guest recovery.

- [ ] T010 [US2] Add failing generated-app ownership tests for both shopper and generic CMS surfaces in `packages/create/tests/`; fix exposed integration defects minimally.
- [ ] T011 [US2] Add failing signed webhook, replay and interrupted-settlement behavior tests in `packages/create/tests/`; fix generated wiring minimally.
- [ ] T012 [US2] Add failing captured-mail guest recovery delivery, redemption, expiry and ownership tests in `packages/create/tests/`; fix only evidenced gaps.
- [ ] T013 [US2] Exercise Stripe test-mode hosted checkout and webhook outcomes where credentials permit; record exact results and blockers in `specs/002-checkout-delivery/quickstart.md`.

## Phase 5: User Story 3 — Compatibility and documentation

**Goal**: an integrator can identify artifacts, configure dependencies and distinguish verified capabilities.
**Independent test**: follow fresh-project instructions and run an existing host without disturbing its identity, routes, data or migrations.

- [ ] T014 [US3] Add failing configuration and host-composition behavior tests in `packages/create/tests/` and `packages/core/tests/`; fix evidenced failures while preserving public interfaces.
- [ ] T015 [US3] Update `packages/create/README.md`, `packages/starter/README.md` and `specs/002-checkout-delivery/quickstart.md` with artifact identity, configuration, storage, provider evidence and single-tenant limits.
- [ ] T016 [US3] Exercise the typed CMS client and the generated starter's actual transport for validation, authorization, errors and effects in `packages/core/tests/` and `packages/create/tests/`.

## Phase 6: Cross-cutting verification

- [ ] T017 Run `vp run ready`, clean candidate checkout smoke and the separate published-alpha catalog smoke; record results in `specs/002-checkout-delivery/quickstart.md`.
- [ ] T018 Recheck constitution, specification and task coverage in `specs/002-checkout-delivery/`; document gaps and verify no release was published.

## Dependencies and execution

T001–T003 precede T004–T006. The candidate artifact path precedes US1, which precedes US2 and US3 because those stories test the delivered checkout. T017–T018 follow all stories. Each behavior slice follows red, green, review and a task-scoped commit; unrelated working-tree changes remain unstaged. T013 may remain blocked only when external test credentials or configuration cannot be obtained, while independent work continues.

T010, T011 and T012 have conceptually separate acceptance criteria but share generated-project fixtures, so do not mark them parallel until fixture ownership is separated. MVP is US1 plus the artifact foundation; privacy and webhook gates remain mandatory before claiming checkout readiness.
