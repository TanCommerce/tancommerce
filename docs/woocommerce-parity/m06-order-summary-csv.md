# Order summary CSV

ORD-016 compares authorized order export with the
[WooCommerce analytics guidance](https://woocommerce.com/document/woocommerce-analytics/).
The starter can download summaries for the current order-list page.

The CMS operation checks staff access and the host's per-order authorization
for every requested order. It returns no CSV if any order is inaccessible.
The export includes order number, statuses, currency, integer minor-unit
amounts and item count. It excludes customer identity, addresses and payment
references. Spreadsheet formula prefixes in text fields are escaped.

Local tests cover CSV escaping and authorized and denied transport paths.
Independent host and released-artifact verification remain open. Full-order
exports, bulk background exports and customer data are outside this slice.
