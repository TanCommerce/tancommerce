# Order retention policy

The [WooCommerce accounts and privacy settings](https://woocommerce.com/document/configuring-woocommerce-settings/accounts-and-privacy/) describe retention for pending, failed, cancelled, refunded and completed orders. This slice provides private staff policy operations and a host-facing planning function.

Null periods retain records indefinitely. The planner recommends trash for eligible unpaid pending, failed or cancelled orders, and anonymization for eligible fulfilled or fully refunded orders. It retains active, held, partially refunded and unrecognized combinations. Calendar months and years use UTC with end-of-month clamping. The host supplies authoritative status-change times and hold decisions.

The host must load the policy, recheck current status and holds, and preserve financial records. The [order contact redaction functions](m06-order-contact-retention.md) provide bounded execution for eligible current checkout fields. The [unpaid order trash functions](m06-order-trash-retention.md) provide reversible execution for eligible orders without financial evidence and with no checkout or a safely released checkout. No worker or full erasure operation is installed. The request preference is stored for host erasure workflows. Inactive-account deletion, account erasure, subscription retention, host execution verification remain open. See ORD-006.

The starter provides a staff settings screen for these preferences.

Run `pnpm --dir packages/starter run order-retention:verify-host` after building. It verifies the built operations with CMS staff authorization and PGlite.

Run the order retention tests and transport parity tests to verify policy access, version conflicts and bounded planning.
