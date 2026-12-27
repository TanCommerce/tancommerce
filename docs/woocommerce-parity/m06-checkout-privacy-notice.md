# Checkout privacy notice

WooCommerce 11.4.1 row ORD-005 includes the checkout privacy notice in
[Accounts and Privacy](https://woocommerce.com/document/configuring-woocommerce-settings/accounts-and-privacy/).
The starter lets authorized CMS staff edit a plain-text notice and displays it
before order submission. An empty notice hides it. The public operation returns
only the notice, while the private settings operations require a CMS staff
session and collection permission. Writes require atomic storage and the current
revision. Invalid stored settings prevent the checkout notice from loading.

Run the checkout privacy notice and transport parity tests and
`vp run --filter @tancommerce/starter checkout-privacy:verify-host`. The host
check exercises the built CMS operations with PGlite and staff authorization.
Then build and open
the starter as staff and as a shopper. Verify save, stale revision, clearing,
and plain-text rendering. Host integration and released-consumer verification
remain separate gates.

This does not implement registration privacy notices, consent collection,
erasure, retention scheduling, legal holds, or host account data handling.
ORD-005 and ORD-006 remain open for those decisions and acceptance scenarios.
