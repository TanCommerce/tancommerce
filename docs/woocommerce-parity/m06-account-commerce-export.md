# Account commerce data export

WooCommerce documents personal data export and erasure requests in
[Accounts and Privacy](https://woocommerce.com/document/configuring-woocommerce-settings/accounts-and-privacy/)
and [Removing personal data from orders](https://woocommerce.com/document/managing-orders/removing-personal-data-from-orders/).
The guidance was checked on 2026-12-23.

The `tancommerceExportMyCommerceDataPage` CMS operation exports the supported
commerce data for a host-verified signed-in shopper. It accepts a cursor and a
limit of 1–25. Continue with `nextCursor` until it is null. The first page
also includes the host's saved billing and shipping addresses when the address
adapter is configured. Each order includes the shopper-visible order details,
recorded email, available checkout destinations and shipping street lines. The operation checks
ownership again for each order and excludes orders without a recorded account
identity. The `unsupportedOrders` count identifies those exclusions.

The caller cannot select an email or account identifier. Guest sessions,
agents and API keys are denied. Invalid stored personal data or an unavailable
configured address adapter fails the page. Responses contain personal data and
must be handled as private by the host.

This operation covers an account's supported commerce records. It omits
host-owned account profile data, guest requests, notes, payment credentials,
provider records and extension data. It provides no erasure, retention policy,
email confirmation workflow or legal compliance determination. M06, M07 and
M08 privacy parity still require those separate decisions and verification.

Run `pnpm --dir packages/starter run privacy-retention:verify-host` after
building core. The CMS/PGlite fixture verifies the public export operation with
separate account identities, saved data and an owned order. It uses synthetic
host authentication and does not verify a deployed identity provider.
