<?php

define('ABSPATH', __DIR__);
require __DIR__ . '/wc-constants.php';
require __DIR__ . '/NumberUtil.php';

$sequentialDiscounts = false;

function get_option($name, $default = false) {
    global $sequentialDiscounts;
    return $name === 'woocommerce_calc_discounts_sequentially'
        ? ($sequentialDiscounts ? 'yes' : 'no')
        : $default;
}

function apply_filters($hook, $value, ...$arguments) {
    return $value;
}

function absint($value) {
    return abs((int) $value);
}

function wp_list_pluck($list, $field) {
    return array_map(
        fn($item) => is_object($item) ? $item->$field : $item[$field],
        $list
    );
}

function wc_get_price_decimals() {
    return 2;
}

function wc_get_rounding_precision() {
    return WC_ROUNDING_PRECISION;
}

require __DIR__ . '/wc-precision-functions.php';

require __DIR__ . '/class-wc-discounts.php';

class CouponFixture {
    public function __construct(
        private string $code,
        private float $amount,
        private ?int $itemLimit = null
    ) {}

    public function get_code() {
        return $this->code;
    }

    public function get_amount() {
        return $this->amount;
    }

    public function get_limit_usage_to_x_items() {
        return $this->itemLimit;
    }
}

class DiscountFixture extends WC_Discounts {
    private function initialize(array $items, CouponFixture $coupon): void {
        $this->set_items($items);
        $this->discounts = [
            $coupon->get_code() => array_fill_keys(array_keys($this->items), 0),
        ];
    }

    private function discountsInInputOrder(array $items): array {
        $discounts = $this->get_discounts_by_item(true);
        $ordered = [];
        foreach ($items as $key => $_item) {
            $ordered[$key] = $discounts[$key] ?? 0;
        }
        return $ordered;
    }

    public function applyPercent(array $items, CouponFixture $coupon): array {
        $this->initialize($items, $coupon);
        $this->apply_coupon_percent($coupon, $this->items);
        return $this->discountsInInputOrder($items);
    }

    public function applyFixedProduct(array $items, CouponFixture $coupon): array {
        $this->initialize($items, $coupon);
        $this->apply_coupon_fixed_product($coupon, $this->items);
        return $this->discountsInInputOrder($items);
    }

    public function applyFixedProductToEligibleItems(
        array $items,
        CouponFixture $coupon,
        array $eligibleKeys
    ): array {
        $this->initialize($items, $coupon);
        // WooCommerce selects coupon-eligible products before its fixed-product calculation.
        // This harness isolates that calculation and receives the selected keys explicitly.
        $eligibleItems = array_intersect_key($this->items, array_fill_keys($eligibleKeys, true));
        $this->apply_coupon_fixed_product($coupon, $eligibleItems);
        return $this->discountsInInputOrder($items);
    }

    public function applyFixedThenPercent(
        array $items,
        CouponFixture $fixedCoupon,
        CouponFixture $percentCoupon
    ): array {
        global $sequentialDiscounts;
        $this->initialize($items, $fixedCoupon);
        $this->apply_coupon_fixed_product($fixedCoupon, $this->items);
        $this->discounts[$percentCoupon->get_code()] = array_fill_keys(array_keys($this->items), 0);
        $sequentialDiscounts = true;
        $this->apply_coupon_percent($percentCoupon, $this->items);
        $sequentialDiscounts = false;
        return $this->get_discounts_by_coupon(true);
    }

    public function applyFixedCart(array $items, CouponFixture $coupon): array {
        $this->initialize($items, $coupon);
        $this->apply_coupon_fixed_cart($coupon, $this->items);
        return $this->discountsInInputOrder($items);
    }
}

function item(string $key, int $unitMinor, int $quantity): object {
    return (object) [
        'key' => $key,
        'quantity' => $quantity,
        'price' => $unitMinor * $quantity,
    ];
}

function percentCase(array $items, float $amount, ?int $limit = null): array {
    return (new DiscountFixture())->applyPercent($items, new CouponFixture('PERCENT', $amount, $limit));
}

$fourCentLines = [];
foreach (['a', 'b', 'c', 'd'] as $key) {
    $fourCentLines[$key] = item($key, 1, 1);
}
$threeCentLines = [];
foreach (['a', 'b', 'c'] as $key) {
    $threeCentLines[$key] = item($key, 1, 1);
}
$itemLimitLines = [
    'sand' => item('sand', 1000, 1),
    'slate' => item('slate', 2000, 3),
];
$bundle = ['bundle' => item('bundle', 3, 3)];
$fixedCartLines = [
    'sand' => item('sand', 2000, 1),
    'slate' => item('slate', 6000, 1),
    'third' => item('third', 10_000, 1),
];
$includedProductLines = [
    'mug' => item('mug', 2000, 3),
    'plate' => item('plate', 3000, 1),
];

$sequential = new DiscountFixture();
$sequentialAmounts = $sequential->applyFixedThenPercent(
    $bundle,
    new CouponFixture('FIXED', 0.01, 1),
    new CouponFixture('PERCENT', 50, 2)
);

$result = [
    'four one-cent lines at 50 percent' => percentCase($fourCentLines, 50),
    'three one-cent lines at the 50 percent half tie' => percentCase($threeCentLines, 50),
    'one three-unit line at 60 percent' => percentCase(['triple' => item('triple', 1, 3)], 60),
    'ten percent coupon limited to two items' => percentCase($itemLimitLines, 10, 2),
    'five-dollar fixed-product coupon limited to two items' =>
        (new DiscountFixture())->applyFixedProduct($itemLimitLines, new CouponFixture('FIXED', 5, 2)),
    'ten-dollar fixed-product coupon on three included items' =>
        (new DiscountFixture())->applyFixedProductToEligibleItems(
            $includedProductLines,
            new CouponFixture('FIXED', 10),
            ['mug']
        ),
    'one-cent fixed-product then sequential 50 percent limited to two units' => $sequentialAmounts,
    'ten-dollar fixed-cart coupon with descending unit prices' =>
        (new DiscountFixture())->applyFixedCart($fixedCartLines, new CouponFixture('CART', 10)),
];

echo json_encode($result, JSON_PRETTY_PRINT | JSON_THROW_ON_ERROR), "\n";
