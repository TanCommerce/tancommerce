<?php
/**
 * Disposable WooCommerce 11.4.2 reference fixture for fee-bearing Revenue
 * totals. Run only in a local test store. It removes only its own marked
 * orders and product before creating the synthetic order.
 */

defined( 'ABSPATH' ) || exit;

const TANCOMMERCE_PARITY_FEE_FIXTURE_META = '_tancommerce_parity_revenue_fee_fixture';

update_option( 'timezone_string', 'UTC' );
update_option( 'woocommerce_currency', 'USD' );

$existing_orders = wc_get_orders(
	array(
		'limit'      => -1,
		'return'     => 'ids',
		'meta_key'   => TANCOMMERCE_PARITY_FEE_FIXTURE_META,
		'meta_value' => 'woo-11.4.2-revenue-fees',
	)
);

foreach ( $existing_orders as $order_id ) {
	$order = wc_get_order( $order_id );
	if ( $order ) {
		$order->delete( true );
	}
}

$product_id = wc_get_product_id_by_sku( 'tancommerce-parity-revenue-fee' );
if ( $product_id ) {
	wp_delete_post( $product_id, true );
}

$product = new WC_Product_Simple();
$product->set_name( 'Revenue fee reference item' );
$product->set_sku( 'tancommerce-parity-revenue-fee' );
$product->set_regular_price( '100.00' );
$product->set_status( 'publish' );
$product->save();

$order = wc_create_order( array( 'status' => 'completed' ) );
$order->add_product(
	$product,
	1,
	array(
		'subtotal'     => '100.00',
		'total'        => '100.00',
		'subtotal_tax' => '0.00',
		'total_tax'    => '0.00',
		'taxes'        => array(
			'subtotal' => array(),
			'total'    => array(),
		),
	)
);

$fee = new WC_Order_Item_Fee();
$fee->set_name( 'Taxable reference fee' );
$fee->set_amount( '5.00' );
$fee->set_tax_status( 'taxable' );
$fee->set_tax_class( '' );
$fee->set_total( '5.00' );
$fee->set_total_tax( '1.00' );
$fee->set_taxes(
	array(
		'subtotal' => array( 1 => '1.00' ),
		'total'    => array( 1 => '1.00' ),
	)
);
$order->add_item( $fee );
$order->set_cart_tax( '1.00' );
$order->set_total( '106.00' );
$order->set_date_paid( new WC_DateTime( '2026-11-01 12:00:00', new DateTimeZone( 'UTC' ) ) );
$order->update_meta_data( TANCOMMERCE_PARITY_FEE_FIXTURE_META, 'woo-11.4.2-revenue-fees' );
$order->save();

Automattic\WooCommerce\Admin\API\Reports\Orders\Stats\DataStore::sync_order( $order->get_id() );

$query = new Automattic\WooCommerce\Admin\API\Reports\Revenue\Query(
	array(
		'after'    => '2026-11-01 00:00:00',
		'before'   => '2026-11-01 23:59:59',
		'interval' => 'day',
		'per_page' => 100,
		'page'     => 1,
		'orderby'  => 'date',
		'order'    => 'ASC',
	)
);

$data = $query->get_data();
$row = (array) ( $data->intervals[0] ?? array() );
$subtotals = (array) ( $row['subtotals'] ?? array() );

WP_CLI::line(
	wp_json_encode(
		array(
			'woocommerce_version' => WC()->version,
			'timezone'            => wc_timezone_string(),
			'order_id'            => $order->get_id(),
			'order_total'         => $order->get_total(),
			'fee_amount'          => $fee->get_amount(),
			'fee_tax'             => $fee->get_total_tax(),
			'interval'            => $row['interval'] ?? null,
			'gross_sales'         => $subtotals['gross_sales'] ?? null,
			'total_sales'         => $subtotals['total_sales'] ?? null,
			'taxes'               => $subtotals['taxes'] ?? null,
			'shipping'            => $subtotals['shipping'] ?? null,
			'net_revenue'         => $subtotals['net_revenue'] ?? null,
		),
		JSON_PRETTY_PRINT
	)
);
