# WooCommerce 11.4.2 Revenue product-refund runtime check

## Environment and method

Observed on 2027-01-02 in the repository's isolated local WooCommerce test
environment using WordPress 7.1, WooCommerce 11.4.2, PHP 8.3, and MariaDB 11.8.
The disposable fixture creates a taxable two-unit product order with $10.00
shipping under a temporary 10% product and shipping tax rate. It then refunds
one unit, $25.00 before tax, and $5.00 shipping, with the corresponding $2.50
product tax and $0.50 shipping tax. It synchronizes order stats and product
lookup rows for both order and refund before querying Revenue with
`segmentby=product`. The fixture removes only its marked objects, temporary tax
rate, and restores the WooCommerce settings it changes.

The fixture is
[`fixtures/woo-11-4-2-revenue-product-refund.php`](./fixtures/woo-11-4-2-revenue-product-refund.php).

## Observed values

WooCommerce 11.4.2 saved product lookup rows with these values.

| Event  | Quantity | Net revenue | Product tax | Shipping | Product gross revenue |
| ------ | -------: | ----------: | ----------: | -------: | --------------------: |
| Sale   |        2 |     $100.00 |      $10.00 |   $10.00 |               $121.00 |
| Refund |       -1 |     -$25.00 |      -$2.50 |   -$5.00 |               -$33.00 |

Across both dates, the WooCommerce product segment reported one net item sold,
$88.00 total sales, -$33.00 in the `refunds` segment field, $7.50 product tax,
$5.00 shipping, $75.00 net revenue, and two order-stat rows. The sale-day
segment had two items, $121.00 total sales, $10.00 product tax, $10.00 shipping,
and $100.00 net revenue. The refund-day segment had one negative item, -$33.00
total sales and refunds, -$2.50 product tax, -$5.00 shipping, -$25.00 net
revenue, and one order-stat row. WooCommerce order-level taxes were $8.00
because they also include the $1.00 sale shipping tax less $0.50 refunded
shipping tax. The product segment's `taxes` field follows product lookup tax
and excludes shipping tax.

TanCommerce segments the saved refund item by its historical
variant-to-product mapping, allocates saved product tax from the item, and
allocates saved shipping and shipping tax by refunded item quantity. Its
generic Revenue contract presents gross `returns` as a positive amount. The
refund therefore contributes positive $33.00 Returns in TanCommerce while net
sales, product taxes, shipping, and total sales reconcile to the WooCommerce
product segment. The sign difference remains an explicit response contract
limitation for field-level parity.

## Limits

This runtime comparison covers one product, one refund event, one refunded
unit, and one product tax rate. It does not verify multiple product identities,
partial refunds across multiple events, zero-value item refunds, fee-only or
shipping-only refund attribution, another currency, or representative-host
behavior. It is bounded local runtime evidence and does not close M13 or
WooCommerce core parity.
