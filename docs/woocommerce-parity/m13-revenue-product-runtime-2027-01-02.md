# WooCommerce 11.4.2 Revenue product-segment runtime check

## Environment and method

Observed on 2027-01-02 in the repository's isolated local WooCommerce test
environment using WordPress 7.1, WooCommerce 11.4.2, PHP 8.3, and MariaDB 11.8.
The checked-in disposable fixture creates one product with two order lines,
two coupon rows, and one cent of untaxed shipping. It explicitly synchronizes
the Orders Stats, Products, and Coupons lookup tables before querying the
tagged Revenue query with `segmentby=product`.

The fixture is
[`fixtures/woo-11-4-2-revenue-product-segment.php`](./fixtures/woo-11-4-2-revenue-product-segment.php).
It marks its own records and removes only those marked records before each
execution. The fixture uses the WooCommerce product synchronization path
`Products\DataStore::sync_order_products()` because Orders Stats synchronization
alone does not populate product lookup rows.

## Observed values

The order had two $50.00 product lines discounted to $42.50 each, $15.00 in
coupon rows ($10.00 and $5.00), and $0.01 shipping. The executable fixture
queried `wc_order_product_lookup` and observed two rows, each with quantity 1,
$42.50 net revenue, $7.50 coupon amount, and $0.005 shipping. The Revenue
product segment was:

| Field        | WooCommerce runtime value |
| ------------ | ------------------------: |
| Orders       |                         1 |
| Items sold   |                         4 |
| Total sales  |                   $170.02 |
| Coupons      |                    $30.00 |
| Coupon count |                         2 |
| Shipping     |                     $0.02 |
| Net revenue  |                   $170.00 |

The segment repeats product lookup values for both coupon rows. The joined
coupon amount also sums once for each product lookup row. This matches the
source-derived lookup join behavior exercised by the TanCommerce product test.
It also confirms the fractional shipping result. The two product lookup rows
each carry $0.005 shipping, the coupon join repeats both rows, and the
aggregated Revenue segment reports $0.02 shipping.

TanCommerce now retains this fraction through product-line quantity allocation
and coupon-join multiplication, then rounds the grouped amount to currency
minor units. The local test expects 2 cents of shipping, $170.00 net sales,
$30.00 coupons, four items, and $170.02 total sales for the same fixture shape.

## Limits

This executable comparison covers one product identity, two order lines, two
coupons, no tax, one-cent shipping, and one UTC day. It does not verify product
refund allocation, tax and shipping-tax combination, multiple product
identities in one order, currencies with other minor-unit conventions,
time-zone and interval behavior, representative-host behavior, or released
behavior. It is bounded reference evidence and does not close M13 or WooCommerce
core parity.
