<?php
// Run with the unmodified WooCommerce 11.4.1 validator and country list paths.
if ( $argc !== 3 ) {
    fwrite( STDERR, "Usage: php verify-customs-reference.php VALIDATOR.php COUNTRIES.php\n" );
    exit( 2 );
}
define( 'ABSPATH', '/' );
function __( $text, $domain = '' ) { return $text; }
function wp_check_invalid_utf8( $text ) { return preg_match( '//u', $text ) ? $text : ''; }
class WC_Data_Exception extends Exception {
    public function __construct( $code, $message, $status ) { parent::__construct( $message, $status ); }
}
class WC_Countries {
    public function country_exists( $code ) {
        global $argv;
        $countries = include $argv[2];
        return isset( $countries[$code] );
    }
}
function WC() { static $wc; return $wc ??= (object) array( 'countries' => new WC_Countries() ); }
require $argv[1];
$validator = Automattic\WooCommerce\Internal\ProductCustoms\CustomsDataValidator::class;
$methods = array(
    'customsCommodityCode' => 'normalize_commodity_code',
    'customsCountryOfOrigin' => 'normalize_country_of_origin',
    'customsDescription' => 'normalize_description',
);
$cases = json_decode( file_get_contents( __DIR__ . '/fixtures/woo-11.4.1-customs-validation.json' ), true, 512, JSON_THROW_ON_ERROR );
$failures = 0;
foreach ( $cases as $case ) {
    try {
        $actual = $validator::{$methods[$case['field']]}( $case['input'] );
    } catch ( WC_Data_Exception $error ) {
        $actual = null;
    }
    if ( $actual !== $case['expected'] ) {
        fwrite( STDERR, 'Mismatch: ' . $case['field'] . "\n" );
        ++$failures;
    }
}
echo count( $cases ) . " WooCommerce customs cases checked.\n";
exit( $failures ? 1 : 0 );
