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
curl --fail --location --silent --show-error --retry 2 --max-time 30 \
  "$base_url/includes/wc-core-functions.php" \
  --output "$reference_dir/wc-core-functions.php"
{
  printf '%s\n' '<?php' 'use Automattic\WooCommerce\Utilities\NumberUtil;'
  sed -n '/^function wc_add_number_precision(/,/^}/p' "$reference_dir/wc-core-functions.php"
  sed -n '/^function wc_round_discount(/,/^}/p' "$reference_dir/wc-core-functions.php"
} > "$reference_dir/wc-precision-functions.php"
grep -q '^function wc_add_number_precision' "$reference_dir/wc-precision-functions.php"
grep -q '^function wc_round_discount' "$reference_dir/wc-precision-functions.php"
cp "$repo_root/scripts/reference/woocommerce-11.3.2-coupon-rounding.php" \
  "$reference_dir/reference.php"

docker run --rm --volume "$reference_dir:/reference:ro" \
  public.ecr.aws/docker/library/php:8.3-cli-alpine \
  php /reference/reference.php
