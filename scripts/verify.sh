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
    vp run --filter @tancommerce/starter test
    ;;
  smoke)
    vp run --cache --filter tancommerce build
    vp run --cache --filter @tancommerce/create build
    smoke
    ;;
  all)
    prepare
    docs
    verify
    smoke
    ;;
  *)
    printf 'Usage: %s [prepare|docs|verify|workspace|starter-tests|smoke|all]\n' "$0" >&2
    exit 2
    ;;
esac
