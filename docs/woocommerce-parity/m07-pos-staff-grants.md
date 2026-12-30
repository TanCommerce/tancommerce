# POS staff action grants

The [11.3.2 capability reference](https://github.com/woocommerce/woocommerce/tree/11.3.2/plugins/woocommerce/includes/pos)
is tracked under INT-19 in the 11.4.1 inventory. TanCommerce uses CMS sessions
and host authorization instead of WordPress role names.

When `pointOfSale.authorizeStaff` is supplied, the host must explicitly grant
each action. Actions are `catalog`, `catalog_feed`, `capabilities`, `quote`, `cash_sale`,
`custom_amount`, `coupon_shopper`, `order_history`, `receipt_print` and `receipt_email`. Location-scoped actions
include the requested location. Catalog search, scan and feed are store-wide, so the
callback receives no location for those actions. The location resolver must
also authorize the requested location. A false result, exception, anonymous
session, agent or API-key session denies access.

The host can grant a POS-only session access to selected operations without
granting CMS collection access. When no action callback is configured, the
existing CMS staff role and catalog collection checks apply. Cash refund
recording has its own `orderRefunds.authorize` grant with the
`record_pos_cash` action. POS store settings still require CMS staff access
to the store settings collection.

Run `vp test --maxWorkers=2 packages/core/tests/pos-staff-grants.test.ts`.
The local test grants a limited session catalog and quote access, then verifies
cash completion, history, receipt delivery, other locations and CMS settings
are denied. Production identity mapping and host grant lifecycle verification
remain open.
