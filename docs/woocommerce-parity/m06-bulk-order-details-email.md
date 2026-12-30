# Bulk order details email

The [WooCommerce order guide](https://woocommerce.com/document/managing-orders/view-edit-or-add-an-order/) describes sending order details from an order. The starter also lets staff select up to 25 eligible orders on the current page and confirm sending their details. This convenience is a TanCommerce addition around the single-order operation.

Core checks staff access and the host's per-order grant in the transaction. Each request uses the recorded order address and a separate request ID. Repeating an ID for the same staff member and order returns the existing queue result. Inaccessible orders return `not_found`. Orders without the required confirmed checkout state return `ineligible` or `not_found`. Marketplace and point-of-sale orders are outside this operation.

An uncertain result can be retried with the same IDs while the page remains open. Reloading the page loses the browser's pending IDs. Check the order audit record before submitting a new request after a reload. A queued result confirms the request was recorded, not that the email was delivered.

Local tests cover authorization, duplicate requests, inaccessible orders, dispatch deduplication and browser retries. After building core, run `pnpm --dir packages/starter run bulk-order-details:verify-host` to exercise the built package through CMS HTTP operations with PGlite. The host check verifies staff denial, confirmation, mixed results, replay and one delivery to the test adapter. Independent host delivery and released-artifact verification remain open.
