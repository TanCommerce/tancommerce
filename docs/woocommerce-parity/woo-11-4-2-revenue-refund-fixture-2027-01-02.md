# WooCommerce 11.4.2 Revenue refund fixture

## Reference environment

The reference ran locally on 2027-01-02 with WordPress 7.1, WooCommerce 11.4.2, PHP 8.3.38, and MariaDB 11.8.10. WordPress and WooCommerce ran in an isolated Docker Compose project with a disposable database. No provider or external payment service was configured. The WooCommerce package came from the official WordPress plugin download for version 11.4.2.

The fixture used WooCommerce's `WC_Order`, `WC_Coupon`, `WC_Tax`, `wc_create_refund`, Orders Stats data store, Coupons Stats data store, and Revenue query. After creating the order and refund, the fixture explicitly synchronized the two analytics lookup data stores before querying Revenue. That synchronization matches the reference application's lookup-table model. The order's coupon lookup did not populate in this local fixture, so coupon count, coupon amount, and pre-discount gross-sales output are retained as observations and excluded from the comparison conclusion.

The relevant reference sources are the tagged [Orders Stats data store](https://github.com/woocommerce/woocommerce/blob/11.4.2/plugins/woocommerce/src/Admin/API/Reports/Orders/Stats/DataStore.php), [Revenue query](https://github.com/woocommerce/woocommerce/blob/11.4.2/plugins/woocommerce/src/Admin/API/Reports/Revenue/Query.php), [Revenue stats controller](https://github.com/woocommerce/woocommerce/blob/11.4.2/plugins/woocommerce/src/Admin/API/Reports/Revenue/Stats/Controller.php), and the official [Revenue report guide](https://woocommerce.com/document/woocommerce-analytics/revenue-report/). The tagged Orders Stats data store calculates returns from the signed order/refund total columns for installations using the new full-refund data model. It reports net revenue from net totals and taxes and shipping from their own columns.

## Fixture and output

The order contained one taxable product priced at $30.00, a $3.00 fixed-product coupon, $4.05 tax, and no shipping. WooCommerce persisted the discounted line at $27.00 plus $4.05 tax, for a $31.05 order total. A partial refund recorded a $9.00 line return and $1.35 line tax, for a $10.35 refund total.

The WooCommerce Revenue API totals for the synchronized order and refund were:

| WooCommerce field             | Runtime value | Use in comparison                                                                                           |
| ----------------------------- | ------------: | ----------------------------------------------------------------------------------------------------------- |
| `refunds` / Returns           |        $10.35 | Accepted. Matches gross refunded item amount including tax.                                                 |
| `taxes`                       |         $2.70 | Accepted. Original $4.05 tax less the $1.35 refunded tax.                                                   |
| `net_revenue`                 |        $18.00 | Accepted. $27.00 discounted net item amount less the $9.00 net item refund.                                 |
| `total_sales`                 |        $20.70 | Accepted. $31.05 order total less the $10.35 refund.                                                        |
| `gross_sales`                 |        $27.00 | Observed only. The missing coupon lookup prevented the expected pre-discount gross and discount adjustment. |
| `coupons` and `coupons_count` |   $0.00 and 0 | Unavailable for comparison because the coupon lookup row was absent.                                        |

A second fixture used a $30.00 taxable line with $4.50 tax and no coupon or shipping. WooCommerce recorded a full $34.50 refund, consisting of $30.00 net and $4.50 tax. The Revenue API returned $34.50 Returns, $0 Taxes, $0 net revenue, and $0 total sales for the fully refunded order. This verifies the aggregate special case documented by the Revenue guide. TanCommerce's corresponding two-day fixture reports $34.50 gross Returns and zero aggregate taxes, net sales, and total sales, with the refund-day interval carrying -$4.50 tax, -$30.00 net sales, and -$34.50 total sales.

The second fixture explicitly queried `date_type=date_paid` over a UTC day range. The synced WooCommerce stats rows stored the parent order on 2027-01-01 and its refund on 2027-01-02. The Revenue API returned the order's $34.50 total sales, $4.50 taxes, and $30.00 net revenue on January 1. It returned $34.50 Returns, -$34.50 total sales, -$4.50 taxes, and -$30.00 net revenue on January 2, with no new order or gross sales. TanCommerce's corresponding refund-day interval matches those values in minor units. This establishes the bounded full-refund event-date case for the paid-date basis in UTC.

A third fixture used the same $30.00 product and $4.50 tax, with a $10.35 partial refund consisting of $9.00 net and $1.35 tax. Its explicit UTC `date_paid` Revenue query placed the order on January 1 and the refund on January 2. The refund-day interval returned $10.35 Returns, -$1.35 Taxes, -$9.00 net revenue, and -$10.35 total sales, with no order or gross sales. TanCommerce's partial-refund builder scenario matches those refund-day amounts. The combined two-day WooCommerce totals were $24.15 total sales, $3.15 taxes, $21.00 net revenue, and $10.35 Returns.

## TanCommerce consequence

The executable result confirms that the Returns measure includes refunded tax while net revenue subtracts the net item return and Taxes separately reflects the refunded-tax deduction. TanCommerce now keeps two internal values for those purposes. Its public `returns` amount includes the gross refund components. Net sales uses the net item and fee return, and total sales reconciles through net item returns, tax, and shipping components. For the $10.35 refund-only example, expected values in minor units are Returns 1,035, Taxes -135, Net sales -900, and Total sales -1,035.

This is bounded local reference evidence. It does not establish coupon analytics, refund-date behavior for created or completed date bases or non-UTC time zones, multi-item rounding, marketplace refund allocation, external-host behavior, or released-package behavior.
