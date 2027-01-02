# M16 WooCommerce 11.4.2 migration compatibility gate

**Observed:** 2027-01-02  
**Current core parity target:** WooCommerce 11.4.2  
**Combined M16 rehearsal reference:** WooCommerce 11.4.2 for bounded local fixtures
**Bounded 11.4.2 tool coverage:** Preview, customer identity, basic orders, guest/paid history, adjusted history and order financial reconciliation for discounts, line/shipping/fee tax, shipping and refunds, product downloads, product CSV, variable catalog/CSV, tax rates and tax classes, and the combined local rehearsal

## Current behavior

The identity-and-money preview, customer identity reconciliation, simple
product CSV planner, variable catalog planner, and variable CSV planner now
accept 11.4.1 and 11.4.2 inputs and report the actual source version where
they emit a reference version. Tax-rate and tax-class planners also accept
both versions and produce their existing schemas for equivalent inputs. The
bounded order planner and order reconciler accept 11.4.2 for orders with no
coupon, shipping, fee, tax or refund adjustment and report the input source
version. Guest-order and paid-order history planners accept 11.4.2 for
unadjusted records. Paid history requires a supplied, matching captured-payment
observation, and does not verify it with the provider. Read-only refund reconciliation accepts 11.4.2 and
reports the source version. The unpaid historical adjustment planners for
discounts, line and shipping tax, shipping, and fees accept 11.4.2 and report
the source version. Historical refund planning accepts the same reviewed
adjustment shapes with independently observed amount-only refunds. These paths
do not verify payment or refund observations with the provider. Adjusted paid
financial fields are reconciled against supplied target observations, without
authenticating payment capture. The combined rehearsal accepts reviewed 11.4.2
snapshots for its bounded local field checks and reports the actual source
version. It still reports `canCutOver: false`, and the fixture does not verify
provider capture or representative-host behavior.
Product-download settings accept 11.4.2 and preserve the source version in the
plan. Every 11.4.2 path is limited to fields each tool consumes. Passing the
combined local rehearsal does not establish complete migration behavior or a
core parity claim.

The combined rehearsal accepts the bounded 11.4.2 fixture and rejects
unreviewed source versions. The preview,
customer reconciliation, simple product CSV, variable catalog, variable CSV,
tax-rate, tax-class, bounded order, guest-history, paid-history, unpaid
adjustment planning, adjusted order financial reconciliation, historical
refund planning, refund reconciliation, product-download, and combined
rehearsal tools have 11.4.2 fixtures. Tools that emit
`referenceVersion` report the input snapshot's version. Their plans still
mark cutover unavailable where that field exists. The identity preview
redacts private source values from its output.

## Why the version gate remains closed

WooCommerce 11.4.2's [release notes](https://developer.woocommerce.com/2026/12/29/woocommerce-11-4-2/)
identify a required WooCommerce database update and changes across checkout,
customers, product data, REST authentication, order tracking and withdrawal
handling. The tagged source comparison is recorded in the
[11.4.2 source inventory](./woo-11-4-2-source-delta.json) and
[delta review](./core-11-4-2-delta.md).

M16 consumes exported products, variations, customers, orders, refunds and tax
rates. The tagged diff adds password exclusion from customer metadata, cleans
customer address values on writes, and filters variation defaults to variation
data keys. The preview uses customer IDs and product/variation identities, and
customer reconciliation uses customer IDs and email only. The variable CSV
exporter is unchanged in the tag diff, while variation-property filtering
applies when WooCommerce creates variations from defaults. The WooCommerce
tax-rate and tax-class source files are also absent from the 11.4.2 diff. The
reviewed TanCommerce variable CSV path consumes exported variation fields and
maps defaults explicitly. The tax planners consume the unchanged tax source
fields. The historical adjustment planners consume order coupon, line-tax,
shipping, fee and refund fields. Corresponding WooCommerce REST order
controller and order data-store files do not appear in the tagged source
inventory. Their 11.4.2 fixtures verify the consumed fields and emitted source
version without asserting broader WooCommerce behavior. Refund reconciliation
compares source refund IDs and amounts with
target observations and does not issue refunds. No refund REST controller or
refund data-store source changed in the tag diff. The product download planner
maps product-file metadata only. It does not migrate historical entitlements,
so it does not establish 11.4.2 anonymized-order download behavior. Although
the 11.4.2 checkout diff changes payment eligibility and
overlapping-attempt safeguards, the source order fields consumed by the basic
identity/line planner are unchanged. That planner excludes adjusted orders
without independent evidence and never authorizes cutover. These bounded
reviews support the covered fields. They do not review every planner's input
and output contract, so the combined rehearsal remains 11.4.1-only.

The TanCommerce coordinator does not run WooCommerce or WordPress database
updates. WooCommerce's database migration procedure remains outside the
TanCommerce import contract. TanCommerce's own closed-store backup and restore
fixture is documented in the [M16 restore rehearsal](./m16-local-restore-rehearsal.md)
and does not substitute for a representative host's backup, rollback or cutover
rehearsal.

## Evidence needed for complete 11.4.2 migration support

- Compare 11.4.1 and 11.4.2 tagged fields consumed by every remaining product,
  variation, customer, order, refund and tax planner and reconciler.
- Add bounded 11.4.2 fixtures for each reviewed source contract, including
  missing, malformed, private, duplicate and unsupported values.
- Make each output report the actual source version and verify mixed or
  unsupported versions fail closed before expanding the coordinator beyond
  its tested bounded inputs.
- Run the complete M16 planner/reconciliation suite against those fixtures,
  then separately rehearse host authorization, backup, restore, rollback and
  released artifacts.

Until that evidence exists, M16 has bounded 11.4.2 local compatibility only.
It cannot support a complete WooCommerce migration or parity claim.
