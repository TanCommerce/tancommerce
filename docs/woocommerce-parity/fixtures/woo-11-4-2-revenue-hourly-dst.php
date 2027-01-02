<?php
/**
 * Disposable WooCommerce 11.4.2 reference fixture for the Revenue hourly
 * report. Run only in a local test store. It removes only orders carrying
 * this fixture's private marker before creating its two synthetic orders.
 */

defined( 'ABSPATH' ) || exit;

const TANCOMMERCE_PARITY_FIXTURE_META = '_tancommerce_parity_hourly_dst_fixture';

update_option( 'timezone_string', 'America/Los_Angeles' );
update_option( 'woocommerce_currency', 'USD' );

$existing_orders = wc_get_orders(
	array(
		'limit'      => -1,
		'return'     => 'ids',
		'meta_key'   => TANCOMMERCE_PARITY_FIXTURE_META,
		'meta_value' => 'woo-11.4.2-hourly-dst',
	)
);

foreach ( $existing_orders as $order_id ) {
	$order = wc_get_order( $order_id );
	if ( $order ) {
		$order->delete( true );
	}
}

$product_id = wc_get_product_id_by_sku( 'tancommerce-parity-hourly-dst' );
if ( $product_id ) {
	wp_delete_post( $product_id, true );
}

$product = new WC_Product_Simple();
$product->set_name( 'Hourly revenue reference item' );
$product->set_sku( 'tancommerce-parity-hourly-dst' );
$product->set_regular_price( '10.00' );
$product->set_status( 'publish' );
$product->save();

$create_order = static function ( string $paid_at, string $price ) use ( $product ): int {
	$order = wc_create_order( array( 'status' => 'completed' ) );
	$order->add_product( $product, 1, array( 'subtotal' => $price, 'total' => $price ) );
	$order->calculate_totals();
	$order->set_date_paid( new WC_DateTime( $paid_at, new DateTimeZone( 'UTC' ) ) );
	$order->update_meta_data( TANCOMMERCE_PARITY_FIXTURE_META, 'woo-11.4.2-hourly-dst' );
	$order->save();
	Automattic\WooCommerce\Admin\API\Reports\Orders\Stats\DataStore::sync_order( $order->get_id() );
	return $order->get_id();
};

$order_ids = array(
	$create_order( '2026-11-01 08:15:00', '10.00' ),
	$create_order( '2026-11-01 09:15:00', '20.00' ),
);

$query = new Automattic\WooCommerce\Admin\API\Reports\Revenue\Query(
	array(
		'after'    => '2026-11-01 00:00:00',
		'before'   => '2026-11-01 23:59:59',
		'interval' => 'hour',
		'per_page' => 100,
		'page'     => 1,
		'orderby'  => 'date',
		'order'    => 'ASC',
	)
);

$data = $query->get_data();
$rows = array_map(
	static function ( $row ): array {
		$row      = (array) $row;
		$subtotals = (array) ( $row['subtotals'] ?? array() );
		return array(
			'interval'       => $row['interval'] ?? null,
			'date_start'     => $row['date_start'] ?? null,
			'date_start_gmt' => $row['date_start_gmt'] ?? null,
			'orders_count'   => $subtotals['orders_count'] ?? null,
			'total_sales'    => $subtotals['total_sales'] ?? null,
		);
	},
	$data->intervals
);

WP_CLI::line(
	wp_json_encode(
		array(
			'woocommerce_version' => WC()->version,
			'timezone'            => wc_timezone_string(),
			'order_ids'           => $order_ids,
			'row_count'           => count( $rows ),
			'nonzero_rows'        => array_values( array_filter( $rows, static fn ( $row ) => $row['orders_count'] > 0 ) ),
			'totals'              => $data->totals,
		),
		JSON_PRETTY_PRINT
	)
);
