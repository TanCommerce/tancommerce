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

class CouponExpiryClock {
    private static int $now;

    public static function setNow(int $now): void {
        self::$now = $now;
    }

    public static function now(): int {
        return self::$now;
    }
}

require __DIR__ . '/class-wc-discounts-fixture.php';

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

$now = 1_900_000_000;
$expiry = $now;
$discounts = new DiscountExpiryFixture();
$couponIsValidAt = static function (CouponExpiryFixture $coupon, int $timestamp) use ($discounts): string {
    CouponExpiryClock::setNow($timestamp);
    return $discounts->couponExpiryIsValid($coupon) ? 'valid' : 'expired';
};
$result = [
    'no expiry' => $couponIsValidAt(new CouponExpiryFixture('NO-EXPIRY', null), $now),
    'future expiry' => $couponIsValidAt(
        new CouponExpiryFixture('FUTURE', new DateTimeImmutable('@' . ($now + 60))),
        $now
    ),
    'past expiry' => $couponIsValidAt(
        new CouponExpiryFixture('EXPIRED', new DateTimeImmutable('@' . ($now - 60))),
        $now
    ),
    'at expiry second' => $couponIsValidAt(
        new CouponExpiryFixture('BOUNDARY', new DateTimeImmutable('@' . $expiry)),
        $expiry
    ),
    'after expiry second' => $couponIsValidAt(
        new CouponExpiryFixture('AFTER-BOUNDARY', new DateTimeImmutable('@' . $expiry)),
        $expiry + 1
    ),
];

$expected = [
    'no expiry' => 'valid',
    'future expiry' => 'valid',
    'past expiry' => 'expired',
    'at expiry second' => 'valid',
    'after expiry second' => 'expired',
];
if ($result !== $expected) {
    fwrite(STDERR, "WooCommerce coupon expiry fixture did not match expected outcomes.\n");
    exit(1);
}

echo json_encode($result, JSON_PRETTY_PRINT | JSON_THROW_ON_ERROR), "\n";
