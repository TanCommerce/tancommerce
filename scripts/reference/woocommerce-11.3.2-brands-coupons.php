<?php

require __DIR__ . '/product-type.php';

function add_filter($hook, $callback, $priority = 10, $acceptedArgs = 1): void {}
function __($value, $domain = null): string { return $value; }

$GLOBALS['couponBrandMeta'] = [];
$GLOBALS['productBrandTerms'] = [];

function get_post_meta($id, $key, $single = false) {
    $map = [
        'product_brands' => 'included_brands',
        'exclude_product_brands' => 'excluded_brands',
    ];
    $field = $map[$key] ?? null;
    return $field === null ? [] : ($GLOBALS['couponBrandMeta'][$id][$field] ?? []);
}

function wp_get_post_terms($productId, $taxonomy, $arguments = []) {
    if ($taxonomy !== 'product_brand' || ($arguments['fields'] ?? null) !== 'ids') {
        throw new RuntimeException('Unexpected WooCommerce brand-term query.');
    }
    return $GLOBALS['productBrandTerms'][$productId] ?? [];
}

class WC_Coupon {
    public const E_WC_COUPON_NOT_APPLICABLE = 100;
    public array $brandSettings = [];

    public function __construct(
        public string $id,
        public string $type,
        array $includedBrands = [],
        array $excludedBrands = [],
    ) {
        $GLOBALS['couponBrandMeta'][$id] = [
            'included_brands' => $includedBrands,
            'excluded_brands' => $excludedBrands,
        ];
    }

    public function get_id(): string { return $this->id; }
    public function is_type($type): bool { return $this->type === $type; }
    public function is_valid_for_cart(): bool { return $this->type === 'fixed_cart'; }
    public function get_coupon_error($code): string { return 'not-applicable'; }
}

class WC_Brands_Brand_Settings_Manager {
    public static function get_brand_settings_on_coupon($coupon): array {
        return $coupon->brandSettings;
    }

    public static function set_brand_settings_on_coupon($coupon): void {
        $coupon->brandSettings = [
            'included_brands' => get_post_meta($coupon->get_id(), 'product_brands', true),
            'excluded_brands' => get_post_meta($coupon->get_id(), 'exclude_product_brands', true),
        ];
    }
}

class WC_Product {
    public function __construct(
        public string $id,
        public string $type = 'simple',
        public ?string $parentId = null,
    ) {}

    public function is_type($type): bool { return $this->type === $type; }
    public function get_parent_id(): string { return $this->parentId ?? ''; }
    public function get_id(): string { return $this->id; }
}

class DiscountsFixture {
    public function __construct(private array $items) {}
    public function get_items(): array { return $this->items; }
}

require __DIR__ . '/class-wc-brands-coupons.php';
$brands = new WC_Brands_Coupons();

function cartItem(WC_Product $product): object {
    return (object) ['product' => $product];
}

function validateCoupon(WC_Coupon $coupon, array $items, bool $fixedCart = false): array {
    try {
        $coupon->type = $fixedCart ? 'fixed_cart' : $coupon->type;
        $valid = $GLOBALS['brands']->is_coupon_valid(true, $coupon, new DiscountsFixture($items));
        $eligible = [];
        $discountEligible = [];
        foreach ($items as $item) {
            $productEligible = $GLOBALS['brands']->is_valid_for_product(true, $item->product, $coupon);
            $eligible[] = $productEligible;
            // WC_Discounts::get_items_to_apply_coupon retains cart-coupon lines
            // even when is_valid_for_product() returns false.
            $discountEligible[] = $productEligible || $coupon->is_valid_for_cart();
        }
        return [
            'valid' => $valid,
            'eligible' => $eligible,
            'discountEligible' => $discountEligible,
            'code' => 0,
        ];
    } catch (Throwable $error) {
        return [
            'valid' => false,
            'eligible' => [],
            'discountEligible' => [],
            'code' => $error->getCode(),
        ];
    }
}

$GLOBALS['productBrandTerms'] = [
    'product-a' => ['brand-a'],
    'product-b' => ['brand-b'],
    'product-parent' => ['brand-a'],
];
$items = [cartItem(new WC_Product('product-a')), cartItem(new WC_Product('product-b'))];
$scenarios = [
    'no brand restriction' => [
        new WC_Coupon('none', 'percent'),
        $items,
        ['valid' => true, 'eligible' => [true, true], 'discountEligible' => [true, true], 'code' => 0],
    ],
    'included brand filters product discounts' => [
        new WC_Coupon('include-a', 'percent', ['brand-a']),
        $items,
        ['valid' => true, 'eligible' => [true, false], 'discountEligible' => [true, false], 'code' => 0],
    ],
    'excluded brand filters product discounts' => [
        new WC_Coupon('exclude-b', 'percent', [], ['brand-b']),
        $items,
        ['valid' => true, 'eligible' => [true, false], 'discountEligible' => [true, false], 'code' => 0],
    ],
    'fixed cart rejects any excluded brand' => [
        new WC_Coupon('fixed-exclude-b', 'fixed_cart', [], ['brand-b']),
        $items,
        ['valid' => false, 'eligible' => [], 'discountEligible' => [], 'code' => 301],
    ],
    'all products excluded rejects coupon' => [
        new WC_Coupon('all-excluded', 'percent', [], ['brand-a']),
        [cartItem(new WC_Product('product-a'))],
        ['valid' => false, 'eligible' => [], 'discountEligible' => [], 'code' => 301],
    ],
    'required brand with no cart match rejects coupon' => [
        new WC_Coupon('missing-inclusion', 'percent', ['brand-c']),
        $items,
        ['valid' => false, 'eligible' => [], 'discountEligible' => [], 'code' => 100],
    ],
    'fixed cart validates included brand then retains all lines for allocation' => [
        new WC_Coupon('fixed-include-a', 'fixed_cart', ['brand-a']),
        $items,
        ['valid' => true, 'eligible' => [true, false], 'discountEligible' => [true, true], 'code' => 0],
    ],
    'variation uses parent product brands' => [
        new WC_Coupon('parent-brand', 'percent', ['brand-a']),
        [cartItem(new WC_Product('variation-a', 'variation', 'product-parent'))],
        ['valid' => true, 'eligible' => [true], 'discountEligible' => [true], 'code' => 0],
    ],
];

$result = [];
foreach ($scenarios as $label => [$coupon, $cartItems, $expected]) {
    $result[$label] = validateCoupon($coupon, $cartItems);
    if ($result[$label] !== $expected) {
        fwrite(STDERR, "WooCommerce brand-coupon scenario failed: {$label}\n");
        exit(1);
    }
}

echo json_encode($result, JSON_PRETTY_PRINT | JSON_THROW_ON_ERROR), "\n";
