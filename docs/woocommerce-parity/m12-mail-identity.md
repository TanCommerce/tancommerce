# Commerce email identity

The [WooCommerce email settings guide](https://woocommerce.com/document/configuring-woocommerce-settings/emails/)
and [11.4.1 settings source](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/includes/admin/settings/class-wc-settings-emails.php)
describe sender identity and email presentation. Reference checked 2026-12-27.

CMS staff can save a sender name, sender address and reply address. Empty values
leave host defaults in place. The starter wraps its injected mail adapter with
`withStoreMailIdentity`. Other hosts must opt in to the same wrapper before
calling `setMailAdapter`. The settings screen reports whether the wrapper is
active. Explicit per-message fields take precedence.

The host owns provider credentials, domain authorization and delivery.
Configuration and preview do not send email. Message templates, per-event
enablement, visual styling and provider delivery remain separate acceptance work.
The local tests exercise staff access, invalid headers, revision conflicts,
private settings, delivery arguments and invalid stored data.

The built-package CMS HTTP check runs with `pnpm --dir packages/starter mail-identity:verify-host` using a recording adapter and simulated staff. It does not verify provider delivery.
