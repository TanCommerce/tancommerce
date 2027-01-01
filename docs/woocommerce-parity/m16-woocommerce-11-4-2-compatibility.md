# M16 WooCommerce 11.4.2 migration compatibility gate

**Observed:** 2027-01-02  
**Current core parity target:** WooCommerce 11.4.2  
**M16 migration-tool reference currently accepted:** WooCommerce 11.4.1

## Current behavior

The combined migration rehearsal and its planners/reconcilers require a source
snapshot whose `woocommerceVersion` is exactly `11.4.1`. Planner reports also
write `referenceVersion: "11.4.1"`. Therefore M16 migration evidence currently
applies to the pinned 11.4.1 input contract only. It does not establish support
for the 11.4.2 core parity target.

The preview and combined rehearsal now have regression tests that explicitly
reject an 11.4.2 snapshot. This prevents a 11.4.2 export from passing through
the 11.4.1 version guard and being reported under the wrong reference version.

## Why the version gate remains closed

WooCommerce 11.4.2's [release notes](https://developer.woocommerce.com/2026/12/29/woocommerce-11-4-2/)
identify a required WooCommerce database update and changes across checkout,
customers, product data, REST authentication, order tracking and withdrawal
handling. The tagged source comparison is recorded in the
[11.4.2 source inventory](./woo-11-4-2-source-delta.json) and
[delta review](./core-11-4-2-delta.md).

M16 consumes exported products, variations, customers, orders, refunds and tax
rates. The 11.4.2 tagged source areas touching products and customers, together
with order and authentication changes, require a field-level review against
those exact migration inputs before the planners can accept 11.4.2. Merely
changing the version guard would leave the accepted report pinned to 11.4.1
and would overstate what the fixture validates.

The TanCommerce coordinator does not run WooCommerce or WordPress database
updates. WooCommerce's database migration procedure remains outside the
TanCommerce import contract. TanCommerce's own closed-store backup and restore
fixture is documented in the [M16 restore rehearsal](./m16-local-restore-rehearsal.md)
and does not substitute for a representative host's backup, rollback or cutover
rehearsal.

## Evidence needed to open the 11.4.2 gate

- Compare 11.4.1 and 11.4.2 tagged product, variation, customer, order, refund
  and tax export fields used by every planner and reconciler.
- Add bounded fixtures derived from 11.4.2 exports, including the changed
  customer, product and order source areas that intersect migration inputs.
- Make each output report the actual source version and verify that mixed or
  unsupported versions fail closed.
- Run the complete M16 planner/reconciliation suite against those fixtures,
  then separately rehearse host authorization, backup, restore, rollback and
  released artifacts.

Until that evidence exists, the M16 migration/adoption milestone remains
version-bounded to 11.4.1 and cannot support a WooCommerce 11.4.2 migration
parity claim.
