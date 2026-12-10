# `@tancommerce/create`

Scaffold a standalone TanStack Start storefront using the published TanCommerce catalog alpha. The CLI bundles the template built from `packages/starter`. Use Node 22.18+, Git, npm, and pnpm.

The create package is pending its first npm release. To use the local build, run these commands from the TanCommerce workspace root and choose a new or empty directory outside the workspace.

```bash
vp run --filter @tancommerce/create build
node packages/create/dist/index.mjs ../my-store
cd ../my-store
node scripts/prepare-cms.mjs
pnpm install
pnpm run seed:demo  # optional
pnpm run dev
```

The intended registry entry point is `npm create @tancommerce@latest my-store`. The generated project includes its own setup guide and scripts.

Run `vp run --filter @tancommerce/create smoke` from the workspace after building the CLI to test its packed binary, standalone installation, and storefront.
