# Policy-based order contact redaction

The [WooCommerce accounts and privacy settings](https://woocommerce.com/document/configuring-woocommerce-settings/accounts-and-privacy/)
describe retention of order personal data. TanCommerce provides a server-only
preview and redaction for current checkout contact fields on eligible fulfilled
or fully refunded single-store orders.

The host calls `previewOrderContactRetention` with the trusted store, order ID
and request UUID. Its authorization callback must verify the caller's authority,
check current legal and operational holds, and return the authoritative time of
the order's status transition in milliseconds. Return `authorized: false` or
`onHold: true` when the request cannot proceed. The same checks run again during
`redactOrderContactForRetention` with the preview token. The host must establish
that removing contact details will not disrupt outstanding support, delivery,
payment, tax, dispute, recovery or communication work.

The configured retention policy determines eligibility. The operation locks the
order, checkout and policy collections and rejects a changed preview. It clears
the current order email and note and the checkout email, note, shipping location,
street and billing country. Financial amounts, payment references, order status
and the pseudonymous checkout ownership key remain intact. Repeating an already
completed preview requires a new preview.

The operation excludes marketplace and POS orders, migrated orders without a
native checkout, active and partially refunded orders, and records with legacy
destination fields. It does not delete CMS revisions, audit events, backups,
related notes, fulfillment records, provider data, host profiles or other
personal data. The host remains responsible for those records and for legal
requirements. No worker or request-confirmation workflow is installed.

The [integration tests](../../packages/core/tests/order-contact-retention.test.ts)
cover eligibility, holds, authorization, concurrent requests, stale previews and
preservation of financial references.

The starter also verifies the built redaction and saved-data clearing exports
with CMS/PGlite. Run `pnpm --dir packages/starter run privacy-retention:verify-host`
after building core. This is a local host fixture, not deployment or legal approval.
