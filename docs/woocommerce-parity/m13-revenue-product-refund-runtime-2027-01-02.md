# WooCommerce 11.4.2 Revenue product-refund runtime check

## Environment and method

Observed on 2027-01-02 in the repository's isolated local WooCommerce test
environment using WordPress 7.1, WooCommerce 11.4.2, PHP 8.3, and MariaDB 11.8.
The disposable fixture creates a taxable two-unit product order with $10.00
shipping under a temporary 10% product and shipping tax rate. It then records
two partial refunds on the same day and a shipping-only refund and a fee-only refund on later dates. Each refund returns one unit for $25.00
before tax and $2.50 product tax, plus $2.50 shipping and $0.25 shipping tax.
It synchronizes order stats and product lookup rows for the order and both
refunds before querying Revenue with `segmentby=product`. The fixture restores
changed WooCommerce settings and removes its marked objects and temporary tax
rate.

The fixture is
[`fixtures/woo-11-4-2-revenue-product-refund.php`](./fixtures/woo-11-4-2-revenue-product-refund.php).

## Observed values

WooCommerce 11.4.2 saved one sale row and two negative refund rows.

| Event    | Quantity | Net revenue | Product tax | Shipping | Product gross revenue |
| -------- | -------: | ----------: | ----------: | -------: | --------------------: |
| Sale     |        2 |     $100.00 |      $10.00 |   $10.00 |               $121.00 |
| Refund 1 |       -1 |     -$25.00 |      -$2.50 |   -$2.50 |               -$30.25 |
| Refund 2 |       -1 |     -$25.00 |      -$2.50 |   -$2.50 |               -$30.25 |

The shipping-only and fee-only refunds have no product lookup rows and
contribute no product segment refund rows. Across the sale and item-refund dates, the
WooCommerce product segment reported zero net items,
$60.50 total sales, -$60.50 in the `refunds` segment field, $5.00 product tax,
$5.00 shipping, $50.00 net revenue, and three order-stat rows. The sale-day
segment had two items and one order row. The refund-day segment had two
negative items, two order rows, -$60.50 total sales and refunds, -$5.00 product
tax, -$5.00 shipping, and -$50.00 net revenue.

TanCommerce segments each saved refund event by the historical
variant-to-product mapping and allocates each saved shipping refund by that
event's refunded item quantity. Its generic Revenue contract presents gross
`returns` as a positive amount. The two events contribute positive $60.50
Returns in TanCommerce while item counts, product tax, shipping, net sales, and
total sales reconcile to the WooCommerce product segment. The sign difference
remains an explicit response contract limitation for field-level parity.

## Limits

This runtime comparison covers one product, two refund events, one refunded
unit per event, and one product tax rate. The shipping-only and fee-only omissions are verified for this product query.
Another currency, representative-host behavior, and released behavior remain
unverified. This is bounded local runtime evidence and
does not close M13 or WooCommerce core parity.
