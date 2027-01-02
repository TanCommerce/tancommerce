<?php
/**
 * Disposable WooCommerce 11.4.2 multiple-coupon Revenue fixture.
 * Run only in a local test store. It removes only objects marked by this fixture.
 */

defined( 'ABSPATH' ) || exit;

const TANCOMMERCE_PARITY_MULTI_COUPON_META = '_tancommerce_parity_revenue_multi_coupon_fixture';
const TANCOMMERCE_PARITY_MULTI_COUPON_VALUE = 'woo-11.4.2-revenue-multi-coupon-segment';

update_option( 'timezone_string', 'UTC' );
update_option( 'woocommerce_currency', 'USD' );

$existing_orders = wc_get_orders(
	array(
		'limit'      => -1,
		'return'     => 'ids',
		'meta_key'   => TANCOMMERCE_PARITY_MULTI_COUPON_META,
		'meta_value' => TANCOMMERCE_PARITY_MULTI_COUPON_VALUE,
	)
);
foreach ( $existing_orders as $order_id ) {
	$order = wc_get_order( $order_id );
	if ( $order ) {
		$order->delete( true );
	}
}

$owned_products = get_posts(
	array(
		'post_type'      => 'product',
		'post_status'    => 'any',
		'fields'         => 'ids',
		'posts_per_page' => -1,
		'meta_key'       => TANCOMMERCE_PARITY_MULTI_COUPON_META,
		'meta_value'     => TANCOMMERCE_PARITY_MULTI_COUPON_VALUE,
	)
);
foreach ( $owned_products as $product_id ) {
	wp_delete_post( $product_id, true );
}
$owned_coupons = get_posts(
	array(
		'post_type'      => 'shop_coupon',
		'post_status'    => 'any',
		'fields'         => 'ids',
		'posts_per_page' => -1,
		'meta_key'       => TANCOMMERCE_PARITY_MULTI_COUPON_META,
		'meta_value'     => TANCOMMERCE_PARITY_MULTI_COUPON_VALUE,
	)
);
foreach ( $owned_coupons as $coupon_id ) {
	wp_delete_post( $coupon_id, true );
}

$product_sku = 'tancommerce-parity-revenue-multi-coupon-segment';
$coupons     = array(
	'tancommerce-segment-10' => '10.00',
	'tancommerce-segment-5'  => '5.00',
);

$product = new WC_Product_Simple();
$product->set_name( 'Revenue multi-coupon reference item' );
$product->set_sku( $product_sku );
$product->set_regular_price( '100.00' );
$product->set_status( 'publish' );
$product->save();
update_post_meta( $product->get_id(), TANCOMMERCE_PARITY_MULTI_COUPON_META, TANCOMMERCE_PARITY_MULTI_COUPON_VALUE );

foreach ( $coupons as $code => $amount ) {
	$coupon = new WC_Coupon();
	$coupon->set_code( $code );
	$coupon->set_discount_type( 'fixed_cart' );
	$coupon->set_amount( $amount );
	$coupon->set_status( 'publish' );
	$coupon->save();
	update_post_meta( $coupon->get_id(), TANCOMMERCE_PARITY_MULTI_COUPON_META, TANCOMMERCE_PARITY_MULTI_COUPON_VALUE );
}

$order = wc_create_order( array( 'status' => 'completed' ) );
$order->add_product(
	$product,
	1,
	array(
		'subtotal'     => '100.00',
		'total'        => '85.00',
		'subtotal_tax' => '0.00',
		'total_tax'    => '0.00',
		'taxes'        => array(
			'subtotal' => array(),
			'total'    => array(),
		),
	)
);

foreach ( $coupons as $code => $amount ) {
	$coupon_item = new WC_Order_Item_Coupon();
	$coupon_item->set_code( $code );
	$coupon_item->set_discount( $amount );
	$coupon_item->set_discount_tax( '0.00' );
	$order->add_item( $coupon_item );
}
$order->set_discount_total( '15.00' );
$order->set_total( '85.00' );
$order->set_date_paid( new WC_DateTime( '2026-11-02 12:00:00', new DateTimeZone( 'UTC' ) ) );
$order->update_meta_data( TANCOMMERCE_PARITY_MULTI_COUPON_META, TANCOMMERCE_PARITY_MULTI_COUPON_VALUE );
$order->save();

Automattic\WooCommerce\Admin\API\Reports\Orders\Stats\DataStore::sync_order( $order->get_id() );
Automattic\WooCommerce\Admin\API\Reports\Coupons\DataStore::sync_order_coupons( $order->get_id() );

$query = new Automattic\WooCommerce\Admin\API\Reports\Revenue\Query(
	array(
		'after'     => '2026-11-02 00:00:00',
		'before'    => '2026-11-02 23:59:59',
		'interval'  => 'day',
		'per_page'  => 100,
		'page'      => 1,
		'orderby'   => 'date',
		'order'     => 'ASC',
		'segmentby' => 'coupon',
	)
);

$data     = $query->get_data();
$totals   = (array) ( $data->totals ?? array() );
$interval = (array) ( $data->intervals[0] ?? array() );
$subtotals = (array) ( $interval['subtotals'] ?? array() );

WP_CLI::line(
	wp_json_encode(
		array(
			'woocommerce_version' => WC()->version,
			'order_id'             => $order->get_id(),
			'coupon_codes'         => array_keys( $coupons ),
			'order_total'          => $order->get_total(),
			'order_totals'         => $totals,
			'interval'             => $interval['interval'] ?? null,
			'interval_segments'    => $subtotals['segments'] ?? array(),
		),
		JSON_PRETTY_PRINT
	)
);
