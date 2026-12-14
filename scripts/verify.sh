#!/bin/sh
set -eu

vp run cms:prepare
vp install --frozen-lockfile
pnpm --dir docs-site --ignore-workspace install --frozen-lockfile
pnpm --dir docs-site --ignore-workspace run typecheck
pnpm --dir docs-site --ignore-workspace run test
pnpm --dir docs-site --ignore-workspace run build
vp run ready
node scripts/check-package-quality.mjs
node scripts/check-packed-consumer.mjs
vp run --filter @tancommerce/create smoke
vp run --filter @tancommerce/create smoke --registry-checkout
