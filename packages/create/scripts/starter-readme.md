# TanCommerce Storefront

This TanStack Start app uses the published TanCommerce catalog alpha with the TanStack CMS admin and local PGlite storage. Use Node 22.18+, Git, npm, and the pnpm version in `package.json`.

```bash
node scripts/prepare-cms.mjs
pnpm install
pnpm run seed:demo
pnpm run dev
```

The setup script builds TanStack CMS from the exact upstream commit used by the TanCommerce alpha. The demo seed is optional and preserves existing records when rerun. Run it while the dev server is stopped.

1. Open `/` at the local URL printed by the dev server. The Stoneware Mug has one in-stock variant and one out-of-stock variant.
2. Open `/admin/content`, select **Product Variants**, and open `DEMO-MUG-SAND`.
3. Change **Price (cents)** from `2400` to `2900`, keep **Published** checked, and click **Publish changes**. Reload `/` to see the new price.

The development server uses local demo staff authentication. Configure real staff authentication before hosting the admin for editors.

Build with `pnpm run build`, then serve the production storefront with `pnpm run start`.
