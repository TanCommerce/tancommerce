# Store setup transfer

The [WooCommerce settings guide](https://woocommerce.com/document/configuring-woocommerce-settings/)
describes store configuration. TanCommerce provides a versioned transfer for
the supported settings below through CMS operations on the checkout-enabled
definition.

The bundle includes store profile, selling countries, currency presentation,
visibility, guest checkout, payment selection, checkout privacy notice, week
start, time zone, measurement units and checkout tax policy. Tax policy
includes the shop tax location, calculation basis, rounding and display
settings. Treat exported files as merchant configuration that may contain
location information and custom text.

1. Call `tancommerceExportStoreSetup` as CMS staff with store settings read access.
   Save the returned `bundle` as JSON.
2. On the target, call `tancommercePreviewStoreSetupImport` with the bundle.
   Review the changed fields and retain the returned `targetRevision` and `previewToken`.
3. Call `tancommerceImportStoreSetup` with the same bundle, target revision and preview token
   as staff with update access. A concurrent settings change returns a conflict.
   Preview again before retrying.

The import validates the complete bundle and writes changes atomically under a
store-settings lock. Base-address tax calculation requires a shop tax address.
A bundle is a full replacement of the listed preferences, including defaults.
The operation does not touch unlisted documents. Unknown fields and versions
are rejected.

Payment credentials, webhook subscriptions, mail configuration, products,
orders, tax rates and classes, shipping zones and methods, host routes and
authentication configuration are excluded. Use the existing [tax rate CSV
operations](../../packages/core/src/tax-rate-csv-ops.ts) and [product CSV
operations](../../packages/core/src/product-csv-import-ops.ts) for their
supported data. Shipping configuration and host settings still require separate
setup and verification. Visibility can affect the host site when its scope is
`site`; review it before applying.

The [integration test](../../packages/core/tests/store-setup-transfer.test.ts)
covers staff authorization, unknown fields, invalid tax policy, concurrent
imports, existing settings readers, stale tax changes, unrelated private data
and restoration. Independent host and released-artifact verification remain open.
