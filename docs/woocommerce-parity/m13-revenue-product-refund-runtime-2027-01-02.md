# WooCommerce 11.4.2 Revenue product-refund runtime check

## Environment and method

Observed on 2027-01-02 in the repository's isolated local WooCommerce test
environment using WordPress 7.1, WooCommerce 11.4.2, PHP 8.3, and MariaDB 11.8.
The disposable fixture creates one product order for two units, $10.00
untaxed shipping, then a refund of one unit and $5.00 shipping. It synchronizes
order stats and product lookup rows for both the order and refund before
querying Revenue with `segmentby=product`.

The fixture is
[`fixtures/woo-11-4-2-revenue-product-refund.php`](./fixtures/woo-11-4-2-revenue-product-refund.php).
It records fixture ownership on its order, refund, and product so a repeated
run removes only its own objects.

## Observed values

WooCommerce 11.4.2 saved product lookup rows with these values.

| Event  | Quantity | Net revenue | Shipping | Product gross revenue |
| ------ | -------: | ----------: | -------: | --------------------: |
| Sale   |        2 |     $100.00 |   $10.00 |               $110.00 |
| Refund |       -1 |     -$25.00 |   -$5.00 |               -$30.00 |

Across both dates, the WooCommerce product segment reported one net item sold,
$80.00 total sales, -$30.00 in the `refunds` segment field, $5.00 shipping,
$75.00 net revenue, and two order-stat rows. The sale-day segment had two
items, $110.00 total sales, $10.00 shipping, and $100.00 net revenue. The
refund-day segment had one negative item, -$30.00 total sales and refunds,
-$5.00 shipping, -$25.00 net revenue, and one order-stat row.

TanCommerce segments the saved refund item by its historical
variant-to-product mapping and allocates the saved shipping refund by refunded
item quantity. Its generic Revenue contract presents gross `returns` as a
positive amount. The refund therefore contributes positive $30.00 Returns in
TanCommerce while net sales, shipping, and total sales reconcile to the
WooCommerce product segment. The sign difference remains an explicit response
contract limitation for field-level parity.

## Limits

This runtime comparison covers one product, one refund event, one refunded
unit, and untaxed shipping. It does not verify taxed item or shipping refunds,
multiple product attribution, partial refunds across multiple events,
zero-value item refunds, fee-only or shipping-only refund attribution, another
currency, or representative-host behavior. Product tax refund arithmetic is
covered by unit-level allocation tests only. This is bounded local runtime
evidence and does not close M13 or WooCommerce core parity.
