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

## Staff CLI

The `tancommerce` package exposes a `tancommerce` command for the same
allowlisted store setup operations. Set `TANCOMMERCE_CMS_ORIGIN` to the
host's HTTPS origin and supply the authenticated CMS staff session cookie
through the environment as `TANCOMMERCE_CMS_COOKIE`. Loopback HTTP is
supported for local development. The command does not follow redirects.
Use a protected environment and do not put session cookies in command
arguments, shell history, or source control.

```sh
tancommerce store-setup export store-setup.json
tancommerce store-setup preview store-setup.json store-setup-preview.json
tancommerce store-setup apply store-setup.json store-setup-preview.json --confirm
```

Export and preview create new files with owner-only permissions. Review the
bundle and the preview's changed field names before applying. A receipt binds
the bundle and target origin. The CMS checks staff access and the current
target revision again on apply. If the target changes, create a new preview
file and review it before retrying. The files contain merchant configuration
and should be stored and removed according to the host's data policy.

The CLI covers the settings listed above. It does not transfer credentials,
products, orders, tax-rate tables, shipping zones, webhook subscriptions or
host authentication and routes. Configure those through their separate
authorized workflows.

## Verification

The [CLI integration test](../../packages/core/tests/store-setup-cli.test.mjs)
runs the command against an authenticated local CMS host. It checks export,
preview, explicit confirmation, changed-bundle rejection, stale-revision
rejection, staff denial and file permissions. Set
`TANCOMMERCE_TEST_PACKED_CLI` to the absolute path of an installed
`tancommerce` executable to run the same scenarios against a packed consumer.
The local package candidate passed that test on 2026-12-30. A published
release and an independently configured host remain separate verification gates.

## Shipping setup CLI

The same staff session can transfer supported shipping zones and built-in
methods using a source namespace and explicit shipping class mappings.

```sh
tancommerce shipping-setup export source-shop shipping.json
tancommerce shipping-setup preview shipping.json mappings.json shipping-preview.json
tancommerce shipping-setup apply shipping.json mappings.json shipping-preview.json --confirm
```

Supply a JSON array of source and target class IDs in `mappings.json`, for
example `[{"sourceId":"source-heavy","targetId":"target-heavy"}]`. Use
`[]` when the bundle has no class references. Create and verify target
classes separately. Review the create and unchanged counts before applying.
The receipt binds the bundle, mappings and target origin. The CMS validates
permissions and replans the append-only import on apply. Conflicting
identities fail; existing records are never overwritten. Identical imports
can be retried safely. The preview does not lock the target against changes.

The CLI integration test covers class mapping changes, staff denial,
confirmation and repeat imports. Shipping extensions and custom methods are
outside this transfer. JSON inputs and responses are limited to 1 MiB.

## Tax and coupon setup CLI

The staff command also supports additional tax classes, WooCommerce tax-rate
CSV and the two-setting coupon policy blueprint. Use the same environment
variables and private file handling described above.

```sh
tancommerce tax-classes export classes.json
tancommerce tax-classes preview classes.json classes-preview.json
tancommerce tax-classes apply classes.json classes-preview.json --confirm
tancommerce tax-rates export rates.csv
tancommerce tax-rates preview rates.csv rates-preview.json
tancommerce tax-rates apply rates.csv rates-preview.json --confirm
tancommerce coupon-setup export coupons.json
tancommerce coupon-setup preview coupons.json coupons-preview.json
tancommerce coupon-setup apply coupons.json coupons-preview.json --confirm
```

Import classes before rates that reference them. Class imports append missing
classes and reject conflicts. Rate imports use the CMS's retry-safe CSV
identity for the exact file contents. A changed CSV is a new import and can
create additional rates. Review existing rates before applying. CSV preview
validates against the current target classes and apply validates again.
The coupon preview includes the current policy and target revisions. A changed
target rejects apply until a new preview is reviewed. All receipts bind the
input and target origin. These commands do not transfer tax policy through
the class or rate files, individual coupons, payment secrets or host settings.

The [local CMS CLI test](../../packages/core/tests/store-setup-cli.test.mjs)
covers staff access, confirmation, class and rate retries, invalid CSV,
changed input and stale coupon revisions. Independent host and released
artifact checks remain open.
