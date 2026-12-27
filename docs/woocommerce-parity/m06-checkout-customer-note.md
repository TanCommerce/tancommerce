# M06 checkout customer notes

The comparison uses WooCommerce 11.4.1. WooCommerce distinguishes a
[customer note entered at checkout](https://woocommerce.com/document/sdc-orderfusion/columns-guide/)
from [staff and system order notes](https://woocommerce.com/document/android-orders/).
Sources checked 2026-12-26.

The starter offers an optional plain-text field. Core validates and stores
up to 1,000 characters on the confirmed checkout and copies the value to the
order for Stripe, registered providers, offline payment and zero-total checkout.
The authorized order administration operation exposes it to staff. It is not
included in payment metadata or ordinary shopper order responses. Account data
exports include the shopper's own note. Hosts remain responsible for retention.

Local acceptance coverage includes invalid input, normalized retries, conflicting
request reuse, private order access, and each order creation path. See
`checkout-note.test.ts`, `provider-checkout-ops.test.ts` and
`offline-payment-checkout.test.ts` in the core tests. The setting to disable
checkout notes and custom checkout fields are outside this slice. Provider and
production host behavior require separate verification.
