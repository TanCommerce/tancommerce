#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
reference_dir="$(mktemp -d)"
trap 'rm -rf "$reference_dir"' EXIT
base_url="https://raw.githubusercontent.com/woocommerce/woocommerce/11.3.2/plugins/woocommerce"

curl --fail --location --silent --show-error --retry 2 --max-time 30 \
  "$base_url/includes/class-wc-discounts.php" \
  --output "$reference_dir/class-wc-discounts.php"
curl --fail --location --silent --show-error --retry 2 --max-time 30 \
  "$base_url/src/Utilities/NumberUtil.php" \
  --output "$reference_dir/NumberUtil.php"
curl --fail --location --silent --show-error --retry 2 --max-time 30 \
  "$base_url/php-stubs/wc-constants.php" \
  --output "$reference_dir/wc-constants.php"
python3 - "$reference_dir/class-wc-discounts.php" "$reference_dir/class-wc-discounts-fixture.php" <<'PY'
from pathlib import Path
import sys

source = Path(sys.argv[1]).read_text()
target = "time() > $coupon->get_date_expires()->getTimestamp()"
if source.count(target) != 1:
    raise SystemExit("Expected one tagged WooCommerce expiry-time comparison")
Path(sys.argv[2]).write_text(
    source.replace(target, "CouponExpiryClock::now() > $coupon->get_date_expires()->getTimestamp()")
)
PY
cp "$repo_root/scripts/reference/woocommerce-11.3.2-coupon-expiry.php" \
  "$reference_dir/reference.php"

docker run --rm --volume "$reference_dir:/reference:ro" \
  public.ecr.aws/docker/library/php:8.3-cli-alpine \
  php /reference/reference.php
