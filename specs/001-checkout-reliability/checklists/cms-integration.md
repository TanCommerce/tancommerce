# CMS Integration Requirements Checklist: Checkout Reliability

**Purpose**: Review the quality of requirements for the CMS integration boundaries added by constitution 1.2.0.
**Created**: 2026-12-11
**Feature**: [Checkout reliability specification](../spec.md)

**Review Ownership**: This is a reviewer-owned requirements-quality artifact. Mark an item `[x]` only when the reviewer determines its criterion is satisfied.
**Marker Semantics**: `[x]` records requirements-quality approval; it does not mean implementation work is complete.

## Requirement Completeness

- [x] CHK001 Are the operations and surfaces subject to the common contract identified, including the boundary of dedicated webhook and guest-recovery requirements? [Completeness, Spec §FR-012]
- [x] CHK002 Are input validation, authorization, error, and effect requirements specified for each enabled operation surface? [Completeness, Spec §FR-012, Spec §SC-007]
- [x] CHK003 Are the host session, route, data, migration, and storage compatibility requirements stated without requiring a particular starter configuration? [Completeness, Spec §FR-014, Plan §CMS seam reconciliation]
- [x] CHK004 Are authorized and denied actor categories specified for both staff recovery data and actions? [Completeness, Spec §FR-009, Spec §FR-013]
- [x] CHK005 Are the requirements for editorial changes, agent proposals, and trusted commerce transactions distinguished? [Completeness, Spec §FR-005, Spec §FR-016]
- [x] CHK006 Are the public catalog read boundary and the conditions for claiming edge compatibility documented? [Completeness, Constitution §II, Plan §CMS seam reconciliation]

## Requirement Clarity

- [x] CHK007 Is the meaning of equivalent validation, authorization, errors, and effects clear enough to compare enabled surfaces? [Clarity, Spec §FR-012, Spec §SC-007]
- [x] CHK008 Are the criteria for explicitly enabling an operation for an agent or MCP surface clear, including money-moving actions? [Clarity, Spec §FR-012, Constitution §I]
- [x] CHK009 Is the scope of host-granted staff authorization clear when a staff member lacks general content-read permission? [Clarity, Spec §FR-009, Spec §FR-013]
- [x] CHK010 Are required storage capabilities and the information an actionable configuration failure must convey defined? [Clarity, Spec §FR-014, Gap]
- [x] CHK011 Are the transaction effects that require attribution, auditability, atomicity, and idempotency distinguished from effects for which those properties do not apply? [Clarity, Spec §FR-016, Ambiguity]
- [x] CHK012 Is the distinction between a single-tenant checkout and future tenant and seller isolation claims unambiguous? [Clarity, Spec §FR-015]

## Requirement Consistency

- [x] CHK013 Do the direct commerce-write requirements align with the separate requirements for editorial and agent review? [Consistency, Spec §FR-005, Spec §FR-016, Constitution §IV]
- [x] CHK014 Do the registered-operation requirements and the dedicated webhook and guest-recovery contracts specify compatible security boundaries? [Consistency, Spec §FR-012, Contracts §checkout-payment, Contracts §guest-order-recovery]
- [x] CHK015 Do requirements for public admin primitives remain consistent with access for explicitly granted staff? [Consistency, Spec §FR-009, Spec §FR-013, Constitution §I]
- [x] CHK016 Are the checkout readiness gates consistent with the stated deferral of catalog edge work? [Consistency, Plan §CMS seam reconciliation, Tasks §Phase 7]

## Acceptance Criteria Quality

- [x] CHK017 Can the specified outcomes for allowed and denied actors be assessed objectively for every enabled operation surface? [Measurability, Spec §SC-007]
- [x] CHK018 Does host-integration acceptance specify observable evidence that existing sessions, routes, data, and migrations remain intact? [Measurability, Spec §SC-008, Gap]
- [x] CHK019 Are the criteria for an acceptable unsupported-storage failure and its guidance objectively assessable? [Measurability, Spec §FR-014, Gap]
- [x] CHK020 Are requirements-quality and implementation-readiness markers distinguished for these integration gates? [Traceability, Tasks §Phase 7]

## Scenario and Edge Case Coverage

- [x] CHK021 Are requirements defined for invalid inputs, denied actors, and unchanged records across the enabled operation surfaces? [Coverage, Spec §FR-012, Spec §SC-007]
- [x] CHK022 Are requirements defined for an explicitly granted staff member who lacks general content-read permission and for a staff member without a grant? [Coverage, Spec §FR-009, Spec §FR-013]
- [x] CHK023 Are failures and recovery expectations specified for incompatible storage, missing capabilities, and unavailable upstream functionality? [Exception Flow, Constitution §II, Spec §FR-014, Plan §CMS seam reconciliation]
- [x] CHK024 Are multi-tenant isolation requirements explicitly deferred without implying that shopper ownership alone establishes tenant or seller isolation? [Coverage, Spec §FR-015, Constitution §V]
- [x] CHK025 Are checkout authorization and privacy requirements clear for the dedicated guest-recovery and provider-notification paths? [Coverage, Spec §FR-011, Spec §FR-012]

## Dependencies and Assumptions

- [x] CHK026 Are the selected upstream revision and the evidence required to establish compatibility identified? [Dependency, Constitution §Technical Constraints]
- [x] CHK027 Are upstream UI, client-typing, and public-read limitations distinguished from implemented TanCommerce guarantees? [Dependency, Plan §CMS seam reconciliation]
- [x] CHK028 Are the host's responsibilities for shopper identity, staff grants, route placement, and required storage capabilities stated consistently? [Assumption, Spec §FR-009, Spec §FR-014, Constitution §I]
- [x] CHK029 Is the scope of the upstream governance wording discrepancy recorded without treating either the starter or the general seam text as unconditional parity? [Conflict, Constitution §IV, Plan §CMS seam reconciliation]

## Review evidence

- CHK001–CHK005: Reviewed against the operation inventory, agent policy,
  staff grant, storage, transaction evidence, and host compatibility details in
  [spec.md](../spec.md#cms-integration-acceptance-details).
- CHK006 and CHK016: [Constitution §II](../../../.specify/memory/constitution.md) and
  [plan.md](../plan.md#cms-seam-reconciliation) distinguish the catalog boundary and its
  deferred edge follow-on from checkout readiness.
- CHK007–CHK015 and CHK017–CHK019: The [integration acceptance details](../spec.md#cms-integration-acceptance-details)
  define comparable outcomes, actor access, actionable storage errors, transaction guarantees,
  and host evidence. [tasks.md](../tasks.md#phase-7-cms-seam-reconciliation) maps those details
  to the still-open implementation and verification work.
- CHK020–CHK025: The checklist ownership note, [spec.md](../spec.md#cms-integration-requirements),
  and the [guest recovery](../contracts/guest-order-recovery.md) and
  [payment](../contracts/checkout-payment.md) contracts distinguish review markers, exception
  behavior, tenant scope, and dedicated endpoint protections.
- CHK026–CHK029: The [plan](../plan.md#cms-seam-reconciliation), its pinned revision,
  [tasks](../tasks.md#phase-7-cms-seam-reconciliation), and constitution record the upstream
  dependencies, host responsibilities, and governance documentation discrepancy.

## Notes

- Mark items `[x]` only after the reviewer determines that the requirements-quality criterion is satisfied.
- Leave items unchecked while they await clarification, correction, or review.
- `/speckit-implement` reads checklist state as a gate and must not change reviewer-owned markers.
- `checklists/requirements.md` has a separate built-in lifecycle maintained by `/speckit-specify` and `/speckit-clarify`.
- Add review findings and supporting references inline.
