#!/bin/sh
set -eu

prepare() {
  if [ "${TANCOMMERCE_SKIP_CMS_PREPARE:-}" != "true" ]; then
    vp run cms:prepare
  fi
  vp install --frozen-lockfile
}

docs() {
  pnpm --dir docs-site --ignore-workspace install --frozen-lockfile
  node docs-site/scripts/check-vite-compatibility.mjs
  pnpm --dir docs-site --ignore-workspace run typecheck
  pnpm --dir docs-site --ignore-workspace run test
  pnpm --dir docs-site --ignore-workspace run build
}

verify() {
  vp run ready
  node scripts/check-publint.mjs
  node scripts/scan-dangling-dts.mjs
  node scripts/check-packed-consumer.mjs
}

smoke() {
  core_version=$(node -p 'require("./packages/create/template/package.json").dependencies.tancommerce')
  if pnpm view "tancommerce@${core_version}" version >/dev/null 2>&1; then
    vp run --filter @tancommerce/create smoke
  else
    printf 'Published tancommerce@%s is not available; skipping registry-backed smoke until release.\n' "$core_version"
  fi
  checkout_version=$(node -p 'require("./packages/create/template-checkout-stable/package.json").dependencies.tancommerce')
  if pnpm view "tancommerce@${checkout_version}" version >/dev/null 2>&1; then
    vp run --filter @tancommerce/create smoke --registry-checkout
  else
    printf 'Published checkout core tancommerce@%s is unavailable; skipping registry checkout smoke until release.\n' "$checkout_version"
  fi
  vp run --filter @tancommerce/create smoke --candidate
}

changeset() {
  base=$(git rev-parse --verify --end-of-options "${1:-origin/main}^{commit}")
  pnpm exec changeset status --since "$base"
}

postgres() {
  : "${TANCOMMERCE_TEST_POSTGRES_URL:?Set TANCOMMERCE_TEST_POSTGRES_URL to a disposable PostgreSQL test database}"
  vp run --cache --filter tancommerce build
  cd packages/core
  vp test tests/min-max-integration.test.ts --maxWorkers=1
  vp test tests/external-checkout-race.test.ts --maxWorkers=1
  vp test tests/coupon-usage-postgres.test.ts --maxWorkers=1
  vp test tests/checkout-payment.test.ts --maxWorkers=1 \
    --testNamePattern='processes concurrent duplicate signed events once across PostgreSQL transactions|serializes concurrent legacy Stripe identity backfills on PostgreSQL|serializes concurrent duplicate Stripe session claims on PostgreSQL'
  vp test tests/paystack-event-recovery.test.ts --testNamePattern='settles duplicate provider work once across overlapping PostgreSQL transactions' --maxWorkers=1
  vp test tests/marketplace-refund-reservation.test.ts --testNamePattern='PostgreSQL transactions' --maxWorkers=1
  vp test tests/marketplace-fulfillment.test.ts --testNamePattern='PostgreSQL transaction' --maxWorkers=1
  vp test tests/marketplace-stripe-destinations.test.ts --testNamePattern='PostgreSQL (connections|transactions)' --maxWorkers=1
}

case "${1:-all}" in
  prepare)
    prepare
    ;;
  docs)
    docs
    ;;
  verify)
    verify
    smoke
    ;;
  workspace)
    verify
    ;;
  starter-tests)
    vp run --cache --filter tancommerce build
    vp run --cache --filter @tancommerce/product-add-ons build
    vp run --cache --filter @tancommerce/product-bundles build
    vp run --filter @tancommerce/starter test
    pnpm --dir packages/starter run operator-status:verify-host
    pnpm --dir packages/starter run product-tax:verify-host
    pnpm --dir packages/starter run privacy-retention:verify-host
    ;;
  smoke)
    vp run --cache --filter tancommerce build
  vp run --no-cache --filter @tancommerce/create build
    smoke
    ;;
  changeset)
    changeset "${2:-}"
    ;;
  postgres)
    postgres
    ;;
  pr)
    prepare
    changeset "${2:-}"
    docs
    verify
    smoke
    ;;
  all)
    prepare
    docs
    verify
    smoke
    ;;
  *)
    printf 'Usage: %s [prepare|docs|verify|workspace|starter-tests|smoke|postgres|all|changeset [base]|pr [base]]\n' "$0" >&2
    exit 2
    ;;
esac
