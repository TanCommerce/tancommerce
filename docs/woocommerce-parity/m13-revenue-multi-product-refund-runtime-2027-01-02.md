# WooCommerce 11.4.2 Revenue multi-product refund runtime check

## Environment and method

Observed on 2027-01-02 in the repository's isolated local WooCommerce test
environment using WordPress 7.1, WooCommerce 11.4.2, PHP 8.3, and MariaDB 11.8.
The disposable fixture creates two taxable products in one order. The products
have one unit each at $50.00 and $60.00, with $10.00 shipping and a temporary
10% tax rate for both products and shipping. One refund returns one unit of
each product, $25.00 and $30.00 before tax, plus $5.00 shipping. Product and
shipping refund taxes are $5.50 and $0.50 respectively. It synchronizes Orders
Stats and product lookup data for both order and refund, then queries Revenue
with `segmentby=product`. The fixture restores changed WooCommerce settings and
removes its marked objects and temporary rate.

The fixture is
[`fixtures/woo-11-4-2-revenue-multi-product-refund.php`](./fixtures/woo-11-4-2-revenue-multi-product-refund.php).

## Observed values

WooCommerce saved these product lookup rows.

| Event  | Product | Quantity | Net revenue | Product tax | Shipping | Product gross revenue |
| ------ | ------- | -------: | ----------: | ----------: | -------: | --------------------: |
| Sale   | First   |        1 |      $50.00 |       $5.00 |    $5.00 |                $60.50 |
| Sale   | Second  |        1 |      $60.00 |       $6.00 |    $5.00 |                $71.50 |
| Refund | First   |       -1 |     -$25.00 |      -$2.50 |   -$2.50 |               -$30.25 |
| Refund | Second  |       -1 |     -$30.00 |      -$3.00 |   -$2.50 |               -$35.75 |

The single $5.00 shipping refund and $0.50 shipping tax were split evenly
across the two refunded product quantities. WooCommerce's product segments
reported these combined values.

| Product | Net items | Total sales | Refunds | Product taxes | Shipping | Net revenue | Order rows |
| ------- | --------: | ----------: | ------: | ------------: | -------: | ----------: | ---------: |
| First   |         0 |      $30.25 | -$30.25 |         $2.50 |    $2.50 |      $25.00 |          2 |
| Second  |         0 |      $35.75 | -$35.75 |         $3.00 |    $2.50 |      $30.00 |          2 |

The saved product tax totals exclude allocated shipping tax from the product
segment `taxes` field. The lookup row's product gross revenue and the segment's
total sales still include its share of shipping tax. This confirms the
quantity-share behavior for one cross-product refund and matches the
TanCommerce allocation test's product identities, quantities, and total split.

## Limits

This comparison covers two product identities, one refund event, one refunded
unit per product, equal refunded quantities, and one tax rate. Unequal refunded
quantities, multiple refunds, fee-only and shipping-only refunds, another
currency, representative-host behavior, and released behavior remain open.
This is bounded local runtime evidence and does not close M13 or WooCommerce
core parity.
