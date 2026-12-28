# Order line CSV

ORD-016 extends the [order summary export](./m06-order-summary-csv.md) with
one CSV row per order line. An order without lines receives a row with empty
line fields. Each row includes order statuses, currency, order totals, variant
ID, quantity, refunded quantity and unit amount. Amounts use integer minor units.
Order totals repeat on each line and must not be summed across lines.

The CMS checks staff access and the host's authorization for each requested
order. A denied or missing order fails the entire request. The endpoint accepts
up to 50 unique order IDs. The starter supports current-page and matching-filter
exports, with the existing 5,000-order limit and a 50,000-line-row limit, with no partial download on failure.
Each request supports at most 5,000 line rows.
Each page is authorized independently. Concurrent changes can affect the result.

Customer identity, addresses, payment references and costs are excluded.
Spreadsheet formula prefixes and CSV delimiters are escaped. This is a bounded
interactive export. Background processing and a full WooCommerce order export
remain open. Local tests cover authorization, transport parity, escaping and
filtered export. Independent host and released-artifact verification remain open.
