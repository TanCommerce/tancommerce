# Order summary CSV

ORD-016 compares authorized order export with the
[WooCommerce analytics guidance](https://woocommerce.com/document/woocommerce-analytics/).
The starter can download summaries for the current order-list page or for all
orders matching the current filters, up to 5,000 authorized summaries.

The CMS operation checks staff access and the host's per-order authorization
for every requested order. It returns no CSV if any order is inaccessible.
The export includes order number, statuses, currency, integer minor-unit
amounts and item count. It excludes customer identity, addresses and payment
references. Spreadsheet formula prefixes in text fields are escaped.

The matching export repeats the filtered list request and the authorized
summary export for each page. The browser downloads a single CSV only after
all pages succeed. Duplicate orders, repeated cursors, changed headers, denied
requests and the row ceiling stop the download. Each export request rechecks
staff access and per-order grants. The result is not a transactionally frozen
snapshot of orders changing during the export.

Local tests cover CSV escaping, paging, filter forwarding, denial and the row
ceiling. Independent host and released-artifact verification remain open.
Full-order data, background export and customer data remain outside this slice.
