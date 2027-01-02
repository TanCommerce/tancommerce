# WooCommerce 11.4.2 Revenue multi-product refund runtime check

## Environment and method

Observed on 2027-01-02 in the repository's isolated local WooCommerce test
environment using WordPress 7.1, WooCommerce 11.4.2, PHP 8.3, and MariaDB 11.8.
The disposable fixture creates two taxable products in one order. The first
product has two units at $50.00 each. The second has one unit at $60.00. The
order has $12.00 shipping and a temporary 10% tax rate for both products and
shipping. One refund returns both units of the first product for $50.00 and one
unit of the second product for $30.00, each before tax, plus $6.00 shipping.
The product refund taxes total $8.00 and shipping refund tax is $0.60. It
synchronizes Orders Stats and product lookup data for both order and refund,
then queries Revenue with `segmentby=product`. The fixture restores changed
WooCommerce settings and removes its marked objects and temporary rate.

The fixture is
[`fixtures/woo-11-4-2-revenue-multi-product-refund.php`](./fixtures/woo-11-4-2-revenue-multi-product-refund.php).

## Observed values

WooCommerce saved these product lookup rows.

| Event  | Product | Quantity | Net revenue | Product tax | Shipping | Product gross revenue |
| ------ | ------- | -------: | ----------: | ----------: | -------: | --------------------: |
| Sale   | First   |        2 |     $100.00 |      $10.00 |    $8.00 |               $118.80 |
| Sale   | Second  |        1 |      $60.00 |       $6.00 |    $4.00 |                $70.40 |
| Refund | First   |       -2 |     -$50.00 |      -$5.00 |   -$4.00 |               -$59.40 |
| Refund | Second  |       -1 |     -$30.00 |      -$3.00 |   -$2.00 |               -$35.20 |

The single $6.00 shipping refund and $0.60 shipping tax were allocated by
refunded quantities. Two refunded units of the first product received $4.00
shipping and $0.40 tax. One refunded unit of the second product received $2.00
shipping and $0.20 tax. WooCommerce's product segments reported these combined
values.

| Product | Net items | Total sales | Refunds | Product taxes | Shipping | Net revenue | Order rows |
| ------- | --------: | ----------: | ------: | ------------: | -------: | ----------: | ---------: |
| First   |         0 |      $59.40 | -$59.40 |         $5.00 |    $4.00 |      $50.00 |          2 |
| Second  |         0 |      $35.20 | -$35.20 |         $3.00 |    $2.00 |      $30.00 |          2 |

The saved product tax totals exclude allocated shipping tax from the product
segment `taxes` field. The lookup row's product gross revenue and the segment's
total sales still include its share of shipping tax. This verifies quantity
weighting across different product and refund quantities. TanCommerce's
multi-product allocation test yields the matching untaxed allocation of $60.00
shipping to the first product and $30.00 to the second in minor-unit fixture
values, with their remaining shipping shares reconciled in the totals.

## Limits

This comparison covers two product identities, one refund event, unequal
refunded quantities, and one tax rate. Multiple refund events, fee-only and
shipping-only refunds, another currency, representative-host behavior, and
released behavior remain open. This is bounded local runtime evidence and does
not close M13 or WooCommerce core parity.
