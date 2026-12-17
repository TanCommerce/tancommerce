#!/usr/bin/env bash
set -euo pipefail

reference_dir="$(mktemp -d)"
trap 'rm -rf "$reference_dir"' EXIT
source_url="https://raw.githubusercontent.com/woocommerce/woocommerce/11.3.2/plugins/woocommerce/includes/class-wc-brands-coupons.php"

curl --fail --location --silent --show-error --retry 2 --max-time 30 \
  "$source_url" \
  --output "$reference_dir/class-wc-brands-coupons.php"
cp "$(dirname "${BASH_SOURCE[0]}")/woocommerce-11.3.2-brands-coupons.php" \
  "$reference_dir/reference.php"
cat > "$reference_dir/product-type.php" <<'PHP'
<?php
namespace Automattic\WooCommerce\Enums;
class ProductType {
    public const VARIATION = 'variation';
}
PHP

docker run --rm --volume "$reference_dir:/reference:ro" \
  public.ecr.aws/docker/library/php:8.3-cli-alpine \
  php /reference/reference.php
