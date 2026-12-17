#!/usr/bin/env bash
set -euo pipefail

reference_dir="$(mktemp -d)"
trap 'rm -rf "$reference_dir"' EXIT

curl --fail --location --silent --show-error --retry 2 --max-time 30 \
  https://raw.githubusercontent.com/woocommerce/woocommerce/11.3.2/plugins/woocommerce/includes/class-wc-coupon.php \
  --output "$reference_dir/class-wc-coupon.php"
curl --fail --location --silent --show-error --retry 2 --max-time 30 \
  https://raw.githubusercontent.com/woocommerce/woocommerce/11.3.2/plugins/woocommerce/includes/class-wc-discounts.php \
  --output "$reference_dir/class-wc-discounts.php"

python3 - "$reference_dir" <<'PY'
from pathlib import Path
import sys

directory = Path(sys.argv[1])


def extract_method(filename: str, signature: str, required: tuple[str, ...]) -> str:
    source = (directory / filename).read_text()
    start = source.find(signature)
    if start < 0 or source.count(signature) != 1:
        raise SystemExit(f"Could not locate the unique WooCommerce 11.3.2 method {signature!r}")
    end = source.find("\n\t}", start)
    if end < 0:
        raise SystemExit(f"Could not locate the end of WooCommerce 11.3.2 method {signature!r}")
    method = source[start : end + len("\n\t}")]
    for snippet in required:
        if snippet not in method:
            raise SystemExit(f"Tagged WooCommerce method changed unexpectedly: {snippet}")
    return method


coupon_method = extract_method(
    "class-wc-coupon.php",
    "\tpublic function is_valid_for_product( $product, $values = array() ) {",
    (
        "$product->get_id(), $product->get_parent_id()",
        "$this->get_product_ids()",
        "$this->get_excluded_product_ids()",
    ),
)
included_method = extract_method(
    "class-wc-discounts.php",
    "\tprotected function validate_coupon_product_ids( $coupon ) {",
    (
        "$item->product->get_id()",
        "$item->product->get_parent_id()",
        "woocommerce_coupon_is_valid_for_product_ids",
    ),
)
excluded_method = extract_method(
    "class-wc-discounts.php",
    "\tprotected function validate_coupon_excluded_product_ids( $coupon ) {",
    (
        "$item->product->get_id()",
        "$item->product->get_parent_id()",
        "woocommerce_coupon_is_valid_for_excluded_product_ids",
    ),
)

fixture = """<?php
namespace Automattic\\WooCommerce\\Enums {
    final class ProductType {
        public const VARIATION = 'variation';
    }
}

namespace {
use Automattic\\WooCommerce\\Enums\\ProductType;

function apply_filters($hook, $value, ...$arguments) {
    return $value;
}

function esc_html__($value, $domain = null) {
    return $value;
}

function esc_html($value) {
    return $value;
}

function wc_get_product_coupon_types() {
    return ['percent', 'fixed_product'];
}

function wc_get_product_cat_ids($productId) {
    return [];
}

class WC_Product {
    public function __construct(
        private int $id,
        private int $parentId = 0,
        private string $type = 'simple',
    ) {}

    public function get_id(): int { return $this->id; }
    public function get_parent_id(): int { return $this->parentId; }
    public function get_name(): string { return (string) $this->id; }
    public function is_type($type): bool { return $this->type === $type; }
    public function is_on_sale(): bool { return false; }
}

class CouponFixture {
    public function __construct(
        private array $productIds = [],
        private array $excludedProductIds = [],
        private array $categories = [],
        private array $excludedCategories = [],
        private string $type = 'percent',
    ) {}

    public function is_type($types): bool {
        return in_array($this->type, (array) $types, true);
    }
    public function get_product_ids(): array { return $this->productIds; }
    public function get_excluded_product_ids(): array { return $this->excludedProductIds; }
    public function get_product_categories(): array { return $this->categories; }
    public function get_excluded_product_categories(): array { return $this->excludedCategories; }
    public function get_exclude_sale_items(): bool { return false; }
    public function get_code(): string { return 'VARIATION-REFERENCE'; }
}

class CouponProductFixture extends CouponFixture {
""" + coupon_method + "\n}\n\nclass CouponCartFixture {\n""" + """
    public function __construct(private array $items) {}

    protected function get_items_to_validate(): array {
        return $this->items;
    }

    public function validateIncluded(CouponFixture $coupon): array {
        try {
            return ['valid' => $this->validate_coupon_product_ids($coupon), 'code' => 0];
        } catch (Throwable $error) {
            return ['valid' => false, 'code' => $error->getCode()];
        }
    }

    public function validateExcluded(CouponFixture $coupon): array {
        try {
            return ['valid' => $this->validate_coupon_excluded_product_ids($coupon), 'code' => 0];
        } catch (Throwable $error) {
            return ['valid' => false, 'code' => $error->getCode()];
        }
    }

""" + included_method + "\n\n" + excluded_method + "\n}\n\n" + """
$navy = new WC_Product(111, 110, ProductType::VARIATION);
$sand = new WC_Product(112, 110, ProductType::VARIATION);

$scenarios = [
    'variation target matches selected variation' =>
        (new CouponProductFixture([111]))->is_valid_for_product($navy),
    'variation target excludes sibling variation' =>
        (new CouponProductFixture([111]))->is_valid_for_product($sand),
    'parent product target matches each variation' => [
        (new CouponProductFixture([110]))->is_valid_for_product($navy),
        (new CouponProductFixture([110]))->is_valid_for_product($sand),
    ],
    'variation exclusion preserves sibling product discount' => [
        (new CouponProductFixture([110], [111]))->is_valid_for_product($navy),
        (new CouponProductFixture([110], [111]))->is_valid_for_product($sand),
    ],
    'fixed-cart variation target requires matching variation' =>
        (new CouponCartFixture([(object) ['product' => $sand]]))
            ->validateIncluded(new CouponFixture([111])),
    'fixed-cart variation target accepts matching variation' =>
        (new CouponCartFixture([(object) ['product' => $navy], (object) ['product' => $sand]]))
            ->validateIncluded(new CouponFixture([111])),
    'fixed-cart variation exclusion rejects matching variation' =>
        (new CouponCartFixture([(object) ['product' => $navy]]))
            ->validateExcluded(new CouponFixture([], [111])),
    'fixed-cart variation exclusion preserves sibling variation' =>
        (new CouponCartFixture([(object) ['product' => $sand]]))
            ->validateExcluded(new CouponFixture([], [111])),
];

$expected = [
    'variation target matches selected variation' => true,
    'variation target excludes sibling variation' => false,
    'parent product target matches each variation' => [true, true],
    'variation exclusion preserves sibling product discount' => [false, true],
    'fixed-cart variation target requires matching variation' => ['valid' => false, 'code' => 109],
    'fixed-cart variation target accepts matching variation' => ['valid' => true, 'code' => 0],
    'fixed-cart variation exclusion rejects matching variation' => ['valid' => false, 'code' => 113],
    'fixed-cart variation exclusion preserves sibling variation' => ['valid' => true, 'code' => 0],
];

if ($scenarios !== $expected) {
    fwrite(STDERR, "WooCommerce 11.3.2 coupon product/variation reference failed\n");
    fwrite(STDERR, json_encode(['expected' => $expected, 'actual' => $scenarios], JSON_PRETTY_PRINT) . "\n");
    exit(1);
}

echo json_encode($scenarios, JSON_PRETTY_PRINT | JSON_THROW_ON_ERROR), "\n";
}
"""
(directory / "reference.php").write_text(fixture)
PY

docker run --rm --volume "$reference_dir:/reference:ro" \
  public.ecr.aws/docker/library/php:8.3-cli-alpine \
  php /reference/reference.php
