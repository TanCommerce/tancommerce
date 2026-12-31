# Registration privacy notice

The [WooCommerce accounts and privacy settings](https://woocommerce.com/document/configuring-woocommerce-settings/accounts-and-privacy/)
include a registration privacy notice. TanCommerce stores a separate plain-text
notice for registration. CMS staff can read and update it in the starter's
privacy notices screen. Updates require a current revision and staff collection
permission. An empty notice hides the notice.

A host registration form can read `tancommerceGetRegistrationPrivacyNotice`
and render the returned notice as text before account creation. The public
operation returns only the notice. Staff settings operations do not expose
private settings to public callers. Store setup export and import include the
notice. Older version 1 bundles without the field default it to empty.

The host owns identity, registration, consent and legal requirements. This
setting does not create accounts or record consent. A host must verify notice
placement in its own registration flow before claiming that integration.

The [core tests](../../packages/core/tests/registration-privacy-notice.test.ts)
cover permissions, validation, revision conflicts and clearing. Run
`pnpm --dir packages/starter run checkout-privacy:verify-host` after building
the core package to verify both notices against a CMS/PGlite host.
