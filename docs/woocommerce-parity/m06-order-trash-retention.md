# Policy-based unpaid order trash

The [WooCommerce accounts and privacy settings](https://woocommerce.com/document/configuring-woocommerce-settings/accounts-and-privacy/)
describe retention periods for pending, failed and cancelled orders. The
[TanCommerce retention policy](m06-order-retention-policy.md) supplies the
eligibility calculation. The server exposes `previewOrderTrashRetention` and
`trashOrderForRetention` for a bounded subset of unpaid orders.

The host supplies a trusted store, order ID and request UUID. Its authorization
callback must verify the caller and store ownership, the actual status transition
time, current legal holds, and any outstanding external payment, fulfillment or
inventory obligations. The callback runs again at execution. A preview token
binds the current order and policy to the request. A changed record or policy
requires a new preview.

The operation uses atomic CMS storage and collection locks. It excludes linked
checkout attempts, pending CMS drafts, marketplace and POS orders, and orders
with recorded payment, refund, fulfillment, download or historical evidence.
CMS reference checks can also refuse deletion. Successful execution performs a
reversible CMS soft delete with a revision and audit entry. It never purges
history or changes provider records. A CMS administrator can restore the order.

The host remains responsible for related records and legal requirements. This
operation does not schedule cleanup or erase personal data from revisions or
backups. The starter host verification exercises the built package with CMS
and PGlite. It does not establish deployment verification. Paid-order contact
redaction is covered separately by [order contact redaction](m06-order-contact-retention.md).

The [integration tests](../../packages/core/tests/order-trash-retention.test.ts)
exercise soft deletion and restoration, authorization, holds, stale previews,
linked attempts, recorded obligations and concurrent requests.

Run `pnpm --dir packages/starter run order-retention:verify-host` after building
the core package to verify the installed server exports against a CMS host.
