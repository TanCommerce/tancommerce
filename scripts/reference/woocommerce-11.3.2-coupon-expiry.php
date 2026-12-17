<?php

define('ABSPATH', __DIR__);
require __DIR__ . '/wc-constants.php';
require __DIR__ . '/NumberUtil.php';

function apply_filters($hook, $value, ...$arguments) {
    return $value;
}

function esc_html__($value, $domain = null) {
    return $value;
}

function esc_html($value) {
    return $value;
}

require __DIR__ . '/class-wc-discounts.php';

class CouponExpiryFixture {
    public function __construct(
        private string $code,
        private ?DateTimeImmutable $expiresAt
    ) {}

    public function get_code(): string {
        return $this->code;
    }

    public function get_date_expires(): ?DateTimeImmutable {
        return $this->expiresAt;
    }
}

class DiscountExpiryFixture extends WC_Discounts {
    public function couponExpiryIsValid(CouponExpiryFixture $coupon): bool {
        try {
            // Exercise WooCommerce's tagged validate_coupon_expiry_date implementation.
            return $this->validate_coupon_expiry_date($coupon);
        } catch (Throwable) {
            return false;
        }
    }
}

$now = time();
$discounts = new DiscountExpiryFixture();
$result = [
    'no expiry' => $discounts->couponExpiryIsValid(new CouponExpiryFixture('NO-EXPIRY', null))
        ? 'valid'
        : 'expired',
    'future expiry' => $discounts->couponExpiryIsValid(
        new CouponExpiryFixture('FUTURE', new DateTimeImmutable('@' . ($now + 60)))
    ) ? 'valid' : 'expired',
    'past expiry' => $discounts->couponExpiryIsValid(
        new CouponExpiryFixture('EXPIRED', new DateTimeImmutable('@' . ($now - 60)))
    ) ? 'valid' : 'expired',
];

echo json_encode($result, JSON_PRETTY_PRINT | JSON_THROW_ON_ERROR), "\n";
