<?php

namespace Automattic\WooCommerce\Enums {
    final class OrderStatus {
        public const COMPLETED = 'completed';
        public const PROCESSING = 'processing';
        public const ON_HOLD = 'on-hold';
    }
}

namespace {
    define('ABSPATH', __DIR__);

    function wc_get_price_decimals(): int {
        return 2;
    }

    function wc_format_decimal($value, int $decimals = 2): string {
        return number_format((float) $value, $decimals, '.', '');
    }

    class WC_Order_Item_Product {
        public function __construct(
            private int $id,
            private int $quantity,
            private float $total,
            private float $totalTax,
            private array $taxes = []
        ) {}

        public function get_id(): int { return $this->id; }
        public function get_order_id(): int { return 1; }
        public function get_quantity(): int { return $this->quantity; }
        public function get_total(): float { return $this->total; }
        public function get_total_tax(): float { return $this->totalTax; }
        public function get_taxes(): array { return ['total' => $this->taxes]; }
    }

    require __DIR__ . '/wc-constants.php';
    require __DIR__ . '/NumberUtil.php';
    require __DIR__ . '/DataUtils.php';

    use Automattic\WooCommerce\Internal\RestApi\Routes\V4\Refunds\DataUtils;

    final class RefundReferenceDataUtils extends DataUtils {
        public function splitInclusive(float $amount, WC_Order_Item_Product $item): array {
            return $this->split_inclusive_by_stored_ratio($amount, $item, wc_get_price_decimals());
        }
    }

    function minor(float $amount): int {
        return (int) round($amount * 100);
    }

    function quantityRefund(
        RefundReferenceDataUtils $utils,
        WC_Order_Item_Product $item,
        array $refundData
    ): int {
        $method = new ReflectionMethod(DataUtils::class, 'compute_quantity_refund_total');
        $method->setAccessible(true);
        return minor($method->invoke($utils, $item, 1, $refundData));
    }

    $utils = new RefundReferenceDataUtils();

    // WooCommerce stores item totals net of tax and stores the tax buckets separately.
    // This mirrors the TanCommerce $10.35 (1035 minor unit) partial refund fixture.
    $discountedLine = new WC_Order_Item_Product(10, 3, 27.00, 4.05, [1 => 2.70, 2 => 1.35]);
    $gross = $utils->compute_line_item_refund_total($discountedLine, 1);
    $taxSplit = $utils->splitInclusive($gross, $discountedLine);

    // WooCommerce independently rounds each quantity request, then closes only the last
    // remaining quantity to the exact line balance when all prior refunds match that rule.
    $threeUnitLine = new WC_Order_Item_Product(20, 3, 1.00, 0.00);
    $sequence = [
        quantityRefund($utils, $threeUnitLine, ['totals' => [], 'qtys' => [], 'line_refunds' => []]),
        quantityRefund($utils, $threeUnitLine, [
            'totals' => [20 => 0.33],
            'qtys' => [20 => -1],
            'line_refunds' => [20 => [['qty' => 1, 'gross' => 0.33]]],
        ]),
        quantityRefund($utils, $threeUnitLine, [
            'totals' => [20 => 0.66],
            'qtys' => [20 => -2],
            'line_refunds' => [20 => [
                ['qty' => 1, 'gross' => 0.33],
                ['qty' => 1, 'gross' => 0.33],
            ]],
        ]),
    ];

    $result = [
        'three-unit quantity refund minor units' => $sequence,
        'discounted multi-rate quantity refund minor units' => minor($gross),
        'discounted multi-rate tax split minor units' => [
            'subtotal' => minor($taxSplit['subtotal']),
            'total_tax' => minor($taxSplit['total_tax']),
            'taxes' => array_map('minor', $taxSplit['taxes']),
        ],
    ];

    $expected = [
        'three-unit quantity refund minor units' => [33, 33, 34],
        'discounted multi-rate quantity refund minor units' => 1035,
        'discounted multi-rate tax split minor units' => [
            'subtotal' => 900,
            'total_tax' => 135,
            'taxes' => [1 => 90, 2 => 45],
        ],
    ];

    if ($result !== $expected) {
        fwrite(STDERR, json_encode(['expected' => $expected, 'actual' => $result], JSON_PRETTY_PRINT) . "\n");
        exit(1);
    }

    echo json_encode($result, JSON_PRETTY_PRINT | JSON_THROW_ON_ERROR), "\n";
}
