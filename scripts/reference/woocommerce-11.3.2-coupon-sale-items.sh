#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
reference_dir="$(mktemp -d)"
trap 'rm -rf "$reference_dir"' EXIT
source_url="https://raw.githubusercontent.com/woocommerce/woocommerce/11.3.2/plugins/woocommerce/includes/class-wc-discounts.php"

curl --fail --location --silent --show-error --retry 2 --max-time 30 \
  "$source_url" \
  --output "$reference_dir/class-wc-discounts.php"
python3 - "$reference_dir/class-wc-discounts.php" "$reference_dir/class-wc-discounts-fixture.php" <<'PY'
from pathlib import Path
import sys

source = Path(sys.argv[1]).read_text()
signature = "\tprotected function validate_coupon_sale_items( $coupon ) {"
start = source.find(signature)
if start < 0 or source.count(signature) != 1:
    raise SystemExit("Could not locate the unique WooCommerce 11.3.2 sale-item validator")
end = source.find("\n\t}\n", start)
if end < 0:
    raise SystemExit("Could not locate the end of the tagged sale-item validator")
method = source[start : end + len("\n\t}")]
for required in (
    "woocommerce_coupon_is_valid_for_sale_items",
    "$item->product->is_on_sale()",
    "),\n\t\t\t\t\t110",
):
    if required not in method:
        raise SystemExit(f"Tagged sale-item validator changed unexpectedly: {required}")

fixture = """<?php
class WC_DiscountsSaleItemsFixture {
    public function __construct(private array $items) {}

    protected function get_items_to_validate(): array {
        return $this->items;
    }

    public function validateSaleItems(object $coupon): array {
        try {
            return ['valid' => $this->validate_coupon_sale_items($coupon), 'code' => 0];
        } catch (Throwable $error) {
            return ['valid' => false, 'code' => $error->getCode()];
        }
    }

""" + method + "\n}\n"
Path(sys.argv[2]).write_text(fixture)
PY
cp "$repo_root/scripts/reference/woocommerce-11.3.2-coupon-sale-items.php" \
  "$reference_dir/reference.php"

docker run --rm --volume "$reference_dir:/reference:ro" \
  public.ecr.aws/docker/library/php:8.3-cli-alpine \
  php /reference/reference.php
