# M09 private vendor and product notes

The [WooCommerce Product Vendors guide](https://woocommerce.com/document/product-vendors/)
and [management FAQ](https://woocommerce.com/document/productvendors-faq/) describe
private notes on vendors and products, red flags, and resolution. The guide was
reviewed on 2026-12-30. This comparison covers documented behavior. The licensed
extension's implementation and version inventory still need independent review.

## TanCommerce contract

Configure `marketplacePrivateNotes` on the TanCommerce plugin with a stable
`marketplaceId` and an `authorize` callback. The callback receives the CMS
session, request, transaction, action, target type and target ID. The host must
verify the staff member's marketplace membership and the target's ownership
and existence for every action. Return `true` only for authorized staff.
The core also rejects anonymous, agent and API-key sessions. Without this
configuration the operations are unavailable.

The starter provides **Marketplace private notes** in the CMS admin. Staff
select a vendor or product ID to load its notes. Pages contain five notes by
default. Regular notes can be edited or deleted. A red flag can be edited while
open and solved with an optional resolution. Solved flags remain visible and
cannot be edited or deleted. Mutations check revisions and create requests use
an idempotency key. Note content stays in a private system collection and is
excluded from marketplace audit events. Hosts migrating an old vendor Notes
field can configure `consumeLegacyVendorNote` to read and clear it in the
supplied transaction, then call `tancommerceMigrateMarketplaceVendorNote`
with the vendor ID during migration. The operation requires the separate
`migrate` grant and labels the resulting note as migrated. Replay does not
create another note. The host must ensure the callback's read and clear are
transactional.

For the vendor's product-note rollup, configure `listVendorProducts` to return
a stable, marketplace-scoped page of product IDs and the full candidate count,
including unpublished products. The operation separately checks read access
to the vendor and each product. It returns counts for products with notes,
with a continuation offset over the candidate products. No note text is
included in the rollup. The starter opens each product's timeline from the
rollup. Configure storage access and retention
for private notes according to the host's policy.

## Evidence and limits

The registered CMS API integration test exercises staff authorization, target
isolation, create replay, stale revisions, deletion, flag resolution and audit
redaction using PostgreSQL-compatible storage. Starter tests exercise loading,
creation and denied access. Run the core and starter private-note tests and the
workspace checks and build to reproduce.

This increment does not automatically discover WooCommerce records or provide
inline note counts in CMS collection lists and edit sidebars. The starter
requires host authorization configuration. A deployed host test and independent
licensed-reference comparison remain open. These limitations prevent a full
Product Vendors parity claim.
