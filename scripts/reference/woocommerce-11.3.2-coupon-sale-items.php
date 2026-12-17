<?php

function apply_filters($hook, $value, ...$arguments) {
    return $value;
}

function esc_html__($value, $domain = null) {
    return $value;
}

function esc_html($value) {
    return $value;
}

require __DIR__ . '/class-wc-discounts-fixture.php';

class SaleProductFixture {
    public function __construct(private bool $onSale) {}

    public function is_on_sale(): bool {
        return $this->onSale;
    }
}

class SaleCouponFixture {
    public function __construct(private bool $excludeSaleItems) {}

    public function get_exclude_sale_items(): bool {
        return $this->excludeSaleItems;
    }

    public function get_code(): string {
        return 'SALE-EXCLUSION';
    }
}

function saleItem(bool $onSale): object {
    return (object) ['product' => new SaleProductFixture($onSale)];
}

$scenarios = [
    'exclusion disabled with a sale item' => [
        new SaleCouponFixture(false),
        [saleItem(true)],
        ['valid' => true, 'code' => 0],
    ],
    'exclusion enabled with regular-priced items' => [
        new SaleCouponFixture(true),
        [saleItem(false), saleItem(false)],
        ['valid' => true, 'code' => 0],
    ],
    'exclusion enabled with a sale-only cart' => [
        new SaleCouponFixture(true),
        [saleItem(true)],
        ['valid' => false, 'code' => 110],
    ],
    'exclusion enabled with a mixed cart' => [
        new SaleCouponFixture(true),
        [saleItem(false), saleItem(true)],
        ['valid' => false, 'code' => 110],
    ],
];

$result = [];
foreach ($scenarios as $label => [$coupon, $items, $expected]) {
    $result[$label] = (new WC_DiscountsSaleItemsFixture($items))->validateSaleItems($coupon);
    if ($result[$label] !== $expected) {
        fwrite(STDERR, "WooCommerce sale-item scenario failed: {$label}\n");
        exit(1);
    }
}

echo json_encode($result, JSON_PRETTY_PRINT | JSON_THROW_ON_ERROR), "\n";
