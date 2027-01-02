# WooCommerce 11.4.2 coupon lookup runtime check

## Environment and scope

Observed 2027-01-02 using WordPress 7.1, WooCommerce 11.4.2, PHP 8.3.38, and MariaDB 11.8.10 in an isolated, disposable Docker Compose project. The fixture used WooCommerce's normal coupon application path, `WC_Order::apply_coupon()`, rather than constructing an order coupon line item directly. The database and containers were removed after the check.

The tagged [Coupons data store](https://github.com/woocommerce/woocommerce/blob/11.4.2/plugins/woocommerce/src/Admin/API/Reports/Coupons/DataStore.php) resolves a coupon ID from the order item's `coupon_info` metadata, then older `coupon_data` metadata, then by coupon code. `sync_order_coupons()` writes that resolved ID, the discount, and the order creation date to `wc_order_coupon_lookup`.

## Observed result

The fixture saved coupon `reference-3-off` with ID `11`, applied it to completed order `12`, and synchronized the coupon report lookup. The saved coupon item contained `coupon_info` `[11,"reference-3-off","fixed_product",3]`. The data store resolved ID `11`. The lookup was empty before synchronization. `sync_order_coupons(12)` returned `true` and wrote one row with `order_id=12`, `coupon_id=11`, `discount_amount=3`, and the order's creation timestamp.

The tagged Coupons Stats data store was then queried for the order's UTC day. Its totals were `amount=3`, `coupons_count=1`, and `orders_count=1`. The one daily interval returned the same three values for 2027-01-02.

The same fixture shape was queried through the tagged Revenue `Query` using `date_type=date_paid`, `interval=day`, and the same UTC day. Revenue totals were `orders_count=1`, `num_items_sold=1`, `total_sales=27`, `coupons=3`, `coupons_count=1`, `refunds=0`, `taxes=0`, `shipping=0`, `net_revenue=27`, and `gross_sales=30`. Its 2027-01-02 interval returned the same values except for the totals-only `products` field.

This confirms the normal WooCommerce coupon-item identity and lookup synchronization path in the named runtime. It resolves the lookup-population concern noted in the earlier [Revenue refund fixture](./woo-11-4-2-revenue-refund-fixture-2027-01-02.md), whose order's lookup row had been absent. That earlier fixture remains valid for its refund, tax, and net-revenue comparisons, while its coupon and pre-discount gross-sales values remain excluded.

## Remaining comparison limits

This check establishes one Coupons Stats data-store query and one Revenue query for a single coupon, completed order, and UTC day. It does not establish multiple coupons or orders, other time zones or interval lengths, filters, export behavior, coupon deletion or legacy-metadata cases, TanCommerce equivalence, host behavior, or released behavior. Those remain open for M13.
