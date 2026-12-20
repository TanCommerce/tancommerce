#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
reference_dir="$(mktemp -d)"
trap 'rm -rf "$reference_dir"' EXIT
base_url="https://raw.githubusercontent.com/woocommerce/woocommerce/11.3.2/plugins/woocommerce"

curl --fail --location --silent --show-error --retry 2 --max-time 30 \
  "$base_url/src/Internal/RestApi/Routes/V4/Refunds/DataUtils.php" \
  --output "$reference_dir/DataUtils.php"
curl --fail --location --silent --show-error --retry 2 --max-time 30 \
  "$base_url/src/Utilities/NumberUtil.php" \
  --output "$reference_dir/NumberUtil.php"
curl --fail --location --silent --show-error --retry 2 --max-time 30 \
  "$base_url/php-stubs/wc-constants.php" \
  --output "$reference_dir/wc-constants.php"
cp "$repo_root/scripts/reference/woocommerce-11.3.2-refund-quantity.php" \
  "$reference_dir/reference.php"

docker run --rm --volume "$reference_dir:/reference:ro" \
  public.ecr.aws/docker/library/php:8.3-cli-alpine \
  php /reference/reference.php
