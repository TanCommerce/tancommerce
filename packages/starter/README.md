# `@tancommerce/starter`

Local TanStack Start reference app for the catalog alpha. It installs `tancommerce` with the upstream CMS admin and PGlite storage.

From the workspace root, run with Node 22.18+, Vite+, Git, and pnpm.

```bash
vp run cms:prepare
vp install
vp run --filter tancommerce build
vp run --filter @tancommerce/starter seed:demo  # optional
vp run --filter @tancommerce/starter dev
```

With seed data, open `/` to see the Stoneware Mug with an in-stock variant and an out-of-stock variant. Under `/admin/content`, open **Product Variants** and change the price of `DEMO-MUG-SAND` from `2400` to `2900` cents. Keep **Published** checked, click **Publish changes**, and reload the storefront to see the new price.

For an empty catalog, use **Products** to create and publish a product, then **Product Variants** to link a published variant with a SKU, price, and inventory count. The demo seed preserves existing records when rerun. Stop the dev server before re-running it so the seed can open the local database.

The starter uses local demo staff auth in development. Provide real staff authentication before hosting it for editors. The alpha only registers the product and variant collections.

For an app outside the monorepo, use the [scaffold CLI](../create/README.md).
