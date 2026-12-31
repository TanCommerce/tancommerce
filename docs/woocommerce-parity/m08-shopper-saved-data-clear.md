# Clearing current shopper saved data

The [WooCommerce accounts and privacy guide](https://woocommerce.com/document/configuring-woocommerce-settings/accounts-and-privacy/)
describes personal data removal and retention. TanCommerce provides server
functions for a host to clear current saved product lists, saved cart items and
the native shipping address book for one store and shopper.

The host calls `previewShopperSavedDataClear` with the trusted store, opaque
shopper owner and a request UUID. Supply an authorization callback that verifies
the request, identity, scope and applicable retention holds. The callback receives
the same subject and an action of `preview` or `clear`. Return true only when
that action is authorized. Keep these functions on the server.

Review the counts, then call `clearShopperSavedData` with the same subject,
preview token and authorization callback. The callback runs again before
writing. The transaction locks the three collections and rejects a changed
snapshot. A repeated token after a successful change requires a new preview.
Other shoppers and stores remain outside the operation.

This clears current records through CMS writes. CMS revisions, audit events,
backups and host data may retain prior values. The host must handle those
retention obligations, active carts, orders, payment providers, account profiles,
external address adapters and extensions. This function alone cannot establish
complete personal data erasure.

The [integration test](../../packages/core/tests/shopper-data-clear.test.ts)
checks denial, changed previews, current records and another shopper's isolation.

Run `pnpm --dir packages/starter run privacy-retention:verify-host` after building
the core package to verify the built clear and contact-redaction exports with a
CMS/PGlite host. The host uses explicit test authorization callbacks.
