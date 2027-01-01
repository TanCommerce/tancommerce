# WooCommerce 11.4.1 evidence index

> Historical index. The current stable core target is WooCommerce 11.4.2,
> released 2026-12-29. The [11.4.2 delta](./core-11-4-2-delta.md) is the
> required current-version source reconciliation. This 11.4.1 index remains
> available for historical evidence and does not close the new delta.

The [machine-readable index](./core-11-4-1-evidence-index.json) supports the
[11.4.1 delta](./core-11-4-1-delta.md). It records the inherited 11.3.2
revision 0.3 inventory and the eight additional candidate rows from the delta.
The initial snapshot describes TanCommerce at `9f5e5186add1554e43d43242064c56ad4a59a115`.
The reference source commits are recorded in the index. Documentation links may
change independently of those tagged sources.

## Reading the evidence

- `deltaSources` and `deltaScope` identify the 11.4.1 changes to inherited rows.
- `historicalEvidenceLinks` identify earlier work. They do not establish
  current behavior or approval for 11.4.1.
- `derived_overview` points to detailed capabilities through `coveredBy`. Overview rows never count toward the claim. Existing direct evidence links are retained for context.
- `bounded_local_evidence` links to local evidence for a limited scenario.
  Read the evidence file for the tested configurations and exclusions.
- `assessment_pending` means the row still needs a current, row-specific
  assessment. It does not establish that the feature is absent.
- A row with `assessmentRevision` records a later bounded assessment at that
  revision. The initial target revision still applies to the original snapshot.
- `remainingGaps` identifies the next verification work. Host, provider and
  released-artifact evidence must be recorded separately where applicable.
- `boundary` describes proposed ownership. Unresolved integration ownership
  requires a decision before implementation.

The 163 source rows include 14 overview rows and 149 candidate capabilities.
Overview rows retain their source links and point to detailed rows through
`coveredBy`. They are excluded from the candidate count following the
historical pricing inventory reconciliation. The counts are a reconciliation working set, not an approved denominator.
Review overlapping source capabilities, the tagged release delta and each
row's acceptance criteria before freezing the 11.4.1 inventory. A core parity
claim requires every required row to satisfy the claim gates in the delta.
This index does not establish a release or a parity claim.

See the [supplemental local evidence](./m08-core-evidence-refresh.md) for
commands and limitations of the later row assessments.

## Selected extensions

The [official listing snapshot](./extensions-current-listing.md) records
Product Vendors 2.6.4, Subscriptions 9.6.0, Product Bundles 8.9.2,
Product Add-Ons 8.8.2 and Min/Max Quantities 5.4.1 as candidates, observed
2026-12-31. See the [Subscriptions 9.6.0 delta](./m10-subscriptions-9-6-0-delta.md)
for the newly identified reminder and cooling-off notice requirements.
Each has its own licensed artifact, inventory and independent approval gate.
The listing is not an approved source artifact. Extension parity remains
separate from the core claim.
