<?php
/**
 * Disposable WooCommerce 11.4.2 Revenue product-refund fixture.
 * Run only in a local test store. It removes only objects marked by this fixture.
 */

defined( 'ABSPATH' ) || exit;

const TANCOMMERCE_PARITY_PRODUCT_REFUND_META = '_tancommerce_parity_revenue_product_refund_fixture';
const TANCOMMERCE_PARITY_PRODUCT_REFUND_VALUE = 'woo-11.4.2-revenue-product-refund';

$options_before = array();
foreach ( array( 'timezone_string', 'woocommerce_currency', 'woocommerce_calc_taxes', 'woocommerce_tax_based_on', 'woocommerce_prices_include_tax' ) as $option_name ) {
	$options_before[ $option_name ] = get_option( $option_name, '__TANCOMMERCE_PARITY_MISSING__' );
}
update_option( 'timezone_string', 'UTC' );
update_option( 'woocommerce_currency', 'USD' );
update_option( 'woocommerce_calc_taxes', 'yes' );
update_option( 'woocommerce_tax_based_on', 'billing' );
update_option( 'woocommerce_prices_include_tax', 'no' );

$existing_rate_ids = $GLOBALS['wpdb']->get_col(
	$GLOBALS['wpdb']->prepare(
		"SELECT tax_rate_id FROM {$GLOBALS['wpdb']->prefix}woocommerce_tax_rates WHERE tax_rate_name = %s",
		'TanCommerce parity product refund fixture'
	)
);
foreach ( $existing_rate_ids as $existing_rate_id ) {
	WC_Tax::_delete_tax_rate( (int) $existing_rate_id );
}
$tax_rate_id = WC_Tax::_insert_tax_rate(
	array(
		'tax_rate_country'  => 'US',
		'tax_rate_state'    => 'CA',
		'tax_rate'          => '10.0000',
		'tax_rate_name'     => 'TanCommerce parity product refund fixture',
		'tax_rate_priority' => 1,
		'tax_rate_compound' => 0,
		'tax_rate_shipping' => 1,
		'tax_rate_order'    => 0,
		'tax_rate_class'    => '',
	)
);

$existing_orders = wc_get_orders(
	array(
		'limit'      => -1,
		'return'     => 'ids',
		'meta_key'   => TANCOMMERCE_PARITY_PRODUCT_REFUND_META,
		'meta_value' => TANCOMMERCE_PARITY_PRODUCT_REFUND_VALUE,
	)
);
foreach ( $existing_orders as $order_id ) {
	$refund_ids = wc_get_orders(
		array(
			'limit'   => -1,
			'return'  => 'ids',
			'type'    => 'shop_order_refund',
			'parent'  => $order_id,
		)
	);
	foreach ( $refund_ids as $refund_id ) {
		$refund = wc_get_order( $refund_id );
		if ( $refund ) {
			$refund->delete( true );
		}
	}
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
		'meta_key'       => TANCOMMERCE_PARITY_PRODUCT_REFUND_META,
		'meta_value'     => TANCOMMERCE_PARITY_PRODUCT_REFUND_VALUE,
	)
);
foreach ( $owned_products as $product_id ) {
	wp_delete_post( $product_id, true );
}

$product = new WC_Product_Simple();
$product->set_name( 'Revenue product refund reference item' );
$product->set_sku( 'tancommerce-parity-revenue-product-refund' );
$product->set_regular_price( '50.00' );
$product->set_tax_status( 'taxable' );
$product->set_status( 'publish' );
$product->save();
update_post_meta( $product->get_id(), TANCOMMERCE_PARITY_PRODUCT_REFUND_META, TANCOMMERCE_PARITY_PRODUCT_REFUND_VALUE );

$order = wc_create_order( array( 'status' => 'completed' ) );
$order->set_date_created( new WC_DateTime( '2026-11-03 12:00:00', new DateTimeZone( 'UTC' ) ) );
$order->set_address(
	array(
		'country'  => 'US',
		'state'    => 'CA',
		'postcode' => '94105',
		'city'     => 'San Francisco',
	),
	'billing'
);
$order->set_address(
	array(
		'country'  => 'US',
		'state'    => 'CA',
		'postcode' => '94105',
		'city'     => 'San Francisco',
	),
	'shipping'
);
$order->add_product( $product, 2 );
$shipping = new WC_Order_Item_Shipping();
$shipping->set_method_title( 'Reference shipping' );
$shipping->set_method_id( 'flat_rate' );
$shipping->set_total( '10.00' );
$order->add_item( $shipping );
$fee = new WC_Order_Item_Fee();
$fee->set_name( 'Reference non-taxable fee' );
$fee->set_amount( '10.00' );
$fee->set_total( '10.00' );
$fee->set_tax_status( 'none' );
$order->add_item( $fee );
$order->calculate_totals( true );
$order->set_date_paid( new WC_DateTime( '2026-11-03 12:00:00', new DateTimeZone( 'UTC' ) ) );
$order->update_meta_data( TANCOMMERCE_PARITY_PRODUCT_REFUND_META, TANCOMMERCE_PARITY_PRODUCT_REFUND_VALUE );
$order->save();

$line_item_id = array_key_first( $order->get_items( 'line_item' ) );
$shipping_item_id = array_key_first( $order->get_items( 'shipping' ) );
$fee_item_id = array_key_first( $order->get_items( 'fee' ) );
$refunds = array();
foreach ( array( '2026-11-04 10:00:00', '2026-11-04 16:00:00' ) as $refund_date ) {
	$refund = wc_create_refund(
		array(
			'amount'       => 30.25,
			'reason'       => 'Product-segment repeated partial refund fixture',
			'order_id'     => $order->get_id(),
			'date_created' => new WC_DateTime( $refund_date, new DateTimeZone( 'UTC' ) ),
			'line_items'   => array(
				$line_item_id     => array( 'qty' => 1, 'refund_total' => 25.00, 'refund_tax' => array( $tax_rate_id => 2.50 ) ),
				$shipping_item_id => array( 'qty' => 1, 'refund_total' => 2.50, 'refund_tax' => array( $tax_rate_id => 0.25 ) ),
			),
		)
	);
	if ( is_wp_error( $refund ) ) {
		throw new RuntimeException( $refund->get_error_message() );
	}
	$refund->update_meta_data( TANCOMMERCE_PARITY_PRODUCT_REFUND_META, TANCOMMERCE_PARITY_PRODUCT_REFUND_VALUE );
	$refund->save();
	$refunds[] = $refund;
}

$shipping_only_refund = wc_create_refund(
	array(
		'amount'       => 5.50,
		'reason'       => 'Shipping-only product-segment parity fixture',
		'order_id'     => $order->get_id(),
		'date_created' => new WC_DateTime( '2026-11-05 12:00:00', new DateTimeZone( 'UTC' ) ),
		'line_items'   => array(
			$shipping_item_id => array( 'qty' => 1, 'refund_total' => 5.00, 'refund_tax' => array( $tax_rate_id => 0.50 ) ),
		),
	)
);
if ( is_wp_error( $shipping_only_refund ) ) {
	throw new RuntimeException( $shipping_only_refund->get_error_message() );
}
$shipping_only_refund->update_meta_data( TANCOMMERCE_PARITY_PRODUCT_REFUND_META, TANCOMMERCE_PARITY_PRODUCT_REFUND_VALUE );
$shipping_only_refund->save();

$fee_only_refund = wc_create_refund(
	array(
		'amount'       => 10.00,
		'reason'       => 'Fee-only product-segment parity fixture',
		'order_id'     => $order->get_id(),
		'date_created' => new WC_DateTime( '2026-11-06 12:00:00', new DateTimeZone( 'UTC' ) ),
		'line_items'   => array(
			$fee_item_id => array( 'qty' => 1, 'refund_total' => 10.00, 'refund_tax' => array() ),
		),
	)
);
if ( is_wp_error( $fee_only_refund ) ) {
	throw new RuntimeException( $fee_only_refund->get_error_message() );
}
$fee_only_refund->update_meta_data( TANCOMMERCE_PARITY_PRODUCT_REFUND_META, TANCOMMERCE_PARITY_PRODUCT_REFUND_VALUE );
$fee_only_refund->save();

Automattic\WooCommerce\Admin\API\Reports\Orders\Stats\DataStore::sync_order( $order->get_id() );
Automattic\WooCommerce\Admin\API\Reports\Products\DataStore::sync_order_products( $order->get_id() );
foreach ( array_merge( $refunds, array( $shipping_only_refund, $fee_only_refund ) ) as $refund ) {
	Automattic\WooCommerce\Admin\API\Reports\Orders\Stats\DataStore::sync_order( $refund->get_id() );
	Automattic\WooCommerce\Admin\API\Reports\Products\DataStore::sync_order_products( $refund->get_id() );
}

$query = new Automattic\WooCommerce\Admin\API\Reports\Revenue\Query(
	array(
		'after'     => '2026-11-03 00:00:00',
		'before'    => '2026-11-04 23:59:59',
		'interval'  => 'day',
		'per_page'  => 100,
		'page'      => 1,
		'orderby'   => 'date',
		'order'     => 'ASC',
		'segmentby' => 'product',
	)
);
$data      = $query->get_data();
$totals    = (array) ( $data->totals ?? array() );
$intervals = array_map(
	static function ( $interval ) {
		$interval = (array) $interval;
	$subtotals = (array) ( $interval['subtotals'] ?? array() );
		return array(
			'interval' => $interval['interval'] ?? null,
			'segments' => $subtotals['segments'] ?? array(),
		);
	},
	$data->intervals ?? array()
);
$lookup_rows = $GLOBALS['wpdb']->get_results(
	$GLOBALS['wpdb']->prepare(
		"SELECT order_id, product_id, product_qty, product_net_revenue, tax_amount, shipping_amount, product_gross_revenue FROM {$GLOBALS['wpdb']->prefix}wc_order_product_lookup WHERE order_id IN (%d, %d, %d, %d, %d) ORDER BY order_id, order_item_id",
		$order->get_id(),
		$refunds[0]->get_id(),
		$refunds[1]->get_id(),
		$shipping_only_refund->get_id(),
		$fee_only_refund->get_id()
	),
	ARRAY_A
);

WP_CLI::line(
	wp_json_encode(
		array(
			'woocommerce_version' => WC()->version,
			'product_id'           => $product->get_id(),
			'tax_rate_id'          => $tax_rate_id,
			'order_id'             => $order->get_id(),
			'refund_ids'           => array_map( static fn( $refund ) => $refund->get_id(), array_merge( $refunds, array( $shipping_only_refund, $fee_only_refund ) ) ),
			'order_total'          => $order->get_total(),
			'refund_totals'        => array_map( static fn( $refund ) => $refund->get_total(), array_merge( $refunds, array( $shipping_only_refund, $fee_only_refund ) ) ),
			'product_lookup_rows'  => $lookup_rows,
			'order_totals'         => $totals,
			'intervals'            => $intervals,
		),
		JSON_PRETTY_PRINT
	)
);

foreach ( array_merge( array_map( static fn( $refund ) => $refund->get_id(), array_merge( $refunds, array( $shipping_only_refund, $fee_only_refund ) ) ), array( $order->get_id() ) ) as $owned_order_id ) {
	$owned_order = wc_get_order( $owned_order_id );
	if ( $owned_order ) {
		$owned_order->delete( true );
	}
}
wp_delete_post( $product->get_id(), true );
WC_Tax::_delete_tax_rate( $tax_rate_id );
foreach ( $options_before as $option_name => $option_value ) {
	if ( '__TANCOMMERCE_PARITY_MISSING__' === $option_value ) {
		delete_option( $option_name );
	} else {
		update_option( $option_name, $option_value );
	}
}
