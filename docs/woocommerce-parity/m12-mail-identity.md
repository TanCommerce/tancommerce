# Commerce email identity

The [WooCommerce email settings guide](https://woocommerce.com/document/configuring-woocommerce-settings/emails/)
and [11.4.1 settings source](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/includes/admin/settings/class-wc-settings-emails.php)
describe sender identity, per-email enablement and presentation. References checked 2027-01-01.

CMS staff can save a sender name, sender address and reply address. Empty values
leave host defaults in place. Staff can independently enable or disable the
existing customer payment-confirmation, order-completed, customer-note,
recorded-refund, customer-backorder, and manually requested order-details notices. All are enabled by default,
including for legacy identity records without notification settings. A disabled
notice is skipped when its order event occurs and is not sent later merely
because the event is re-enabled. Disabling a queued backorder notice records a
terminal disabled outcome so later re-enabling does not send that old notice.
Disabling customer-note email still lets authorized staff save the note for the
shopper's order history, including when no mail adapter is configured.

The starter wraps its injected mail adapter with `withStoreMailIdentity`. Other
hosts must opt in to the same wrapper before calling `setMailAdapter`. The
settings screen reports whether the wrapper is active. Explicit per-message
sender and reply fields take precedence. Staff may set a subject and append
plain-text content for each of the five supported events. `{order_number}` is
the only accepted template placeholder. Content is escaped when appended to an
HTML message. Empty subject and content retain the generated defaults.

The host owns provider credentials, domain authorization and delivery.
Configuration and previews do not send email. The starter shows synthetic
sample messages for each configured event at desktop and mobile widths. The
sample uses a fixed order number and representative body, so it does not render
real order values or product-specific purchase notes. Event switches and editable
subjects/additional content cover the five lifecycle notices and manual order-details messages.
The order-details message only applies to confirmed paid orders and does not
include an unpaid invoice payment link. Template delivery for all six event types has focused
tests. Confirmation and refund tests also cover HTML escaping. A disabled
backorder notice becomes terminal and remains unsent after settings are enabled
again.
The host check verifies the settings HTTP
round-trip using the built core package and a recording adapter. WooCommerce's
remaining order, account, refund and review-request notifications, actual-order
preview data, full rendered email templates, richer HTML editing, external provider delivery,
independent host behavior and released-package verification remain open. Local tests also
exercise staff access, invalid headers and placeholders, revision conflicts,
private settings, disabled-event skips, delivery arguments and legacy defaults.

The built-package CMS HTTP check runs with `pnpm --dir packages/starter mail-identity:verify-host` using a recording adapter and simulated staff. It checks enabled defaults, saves custom per-event choices and templates, reloads the saved values, and verifies sender identity application. It does not deliver through or verify an external mail provider.
