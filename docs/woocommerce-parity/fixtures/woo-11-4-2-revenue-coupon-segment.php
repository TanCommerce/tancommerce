<?php
/**
 * Disposable WooCommerce 11.4.2 coupon-segment Revenue fixture.
 * Run only in a local test store. It removes only objects marked by this fixture.
 */

defined( 'ABSPATH' ) || exit;

const TANCOMMERCE_PARITY_COUPON_FIXTURE_META = '_tancommerce_parity_revenue_coupon_fixture';

update_option( 'timezone_string', 'UTC' );
update_option( 'woocommerce_currency', 'USD' );

$existing_orders = wc_get_orders(
	array(
		'limit'      => -1,
		'return'     => 'ids',
		'meta_key'   => TANCOMMERCE_PARITY_COUPON_FIXTURE_META,
		'meta_value' => 'woo-11.4.2-revenue-coupon-segment',
	)
);

foreach ( $existing_orders as $order_id ) {
	$order = wc_get_order( $order_id );
	if ( $order ) {
		$order->delete( true );
	}
}

$product_id = wc_get_product_id_by_sku( 'tancommerce-parity-revenue-coupon-segment' );
if ( $product_id ) {
	wp_delete_post( $product_id, true );
}

$coupon_id = wc_get_coupon_id_by_code( 'tancommerce-segment-10' );
if ( $coupon_id ) {
	wp_delete_post( $coupon_id, true );
}

$product = new WC_Product_Simple();
$product->set_name( 'Revenue coupon segment reference item' );
$product->set_sku( 'tancommerce-parity-revenue-coupon-segment' );
$product->set_regular_price( '100.00' );
$product->set_status( 'publish' );
$product->save();

$coupon = new WC_Coupon();
$coupon->set_code( 'tancommerce-segment-10' );
$coupon->set_discount_type( 'fixed_cart' );
$coupon->set_amount( '10.00' );
$coupon->set_status( 'publish' );
$coupon->save();

$order = wc_create_order( array( 'status' => 'completed' ) );
$order->add_product(
	$product,
	1,
	array(
		'subtotal'     => '100.00',
		'total'        => '90.00',
		'subtotal_tax' => '0.00',
		'total_tax'    => '0.00',
		'taxes'        => array(
			'subtotal' => array(),
			'total'    => array(),
		),
	)
);

$coupon_item = new WC_Order_Item_Coupon();
$coupon_item->set_code( 'tancommerce-segment-10' );
$coupon_item->set_discount( '10.00' );
$coupon_item->set_discount_tax( '0.00' );
$order->add_item( $coupon_item );
$order->set_discount_total( '10.00' );
$order->set_total( '90.00' );
$order->set_date_paid( new WC_DateTime( '2026-11-01 12:00:00', new DateTimeZone( 'UTC' ) ) );
$order->update_meta_data( TANCOMMERCE_PARITY_COUPON_FIXTURE_META, 'woo-11.4.2-revenue-coupon-segment' );
$order->save();

Automattic\WooCommerce\Admin\API\Reports\Orders\Stats\DataStore::sync_order( $order->get_id() );
Automattic\WooCommerce\Admin\API\Reports\Coupons\DataStore::sync_order_coupons( $order->get_id() );

$query = new Automattic\WooCommerce\Admin\API\Reports\Revenue\Query(
	array(
		'after'     => '2026-11-01 00:00:00',
		'before'    => '2026-11-01 23:59:59',
		'interval'  => 'day',
		'per_page'  => 100,
		'page'      => 1,
		'orderby'   => 'date',
		'order'     => 'ASC',
		'segmentby' => 'coupon',
	)
);

$data      = $query->get_data();
$totals    = (array) ( $data->totals ?? array() );
$interval  = (array) ( $data->intervals[0] ?? array() );
$subtotals = (array) ( $interval['subtotals'] ?? array() );

WP_CLI::line(
	wp_json_encode(
		array(
			'woocommerce_version' => WC()->version,
			'order_id'             => $order->get_id(),
			'coupon_id'            => $coupon->get_id(),
			'coupon_code'          => $coupon->get_code(),
			'order_total'          => $order->get_total(),
			'interval'             => $interval['interval'] ?? null,
			'order_totals'         => $totals,
			'interval_segments'    => $subtotals['segments'] ?? array(),
		),
		JSON_PRETTY_PRINT
	)
);
