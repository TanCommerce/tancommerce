# `@tancommerce/create`

Scaffold a local TanStack Start storefront with TanCommerce. This prerelease CLI requires Node.js 22.18 or newer, Git, and pnpm.

## Create a catalog demo

```bash
pnpm dlx @tancommerce/create@alpha my-store
cd my-store
node scripts/prepare-cms.mjs
pnpm install
pnpm run dev
```

The default template is a catalog demo. It seeds sample products into local PGlite storage and uses demo staff authentication. The published template pins its own TanCommerce and TanStack CMS versions. Review the generated `package.json`, `pnpm-workspace.yaml`, and README for those pins and setup details. Do not assume it uses the newest core package just because the CLI was installed with `@alpha`.

## Create a checkout example

Pass `--checkout` to create a single-merchant, platform-owned Stripe example:

```bash
pnpm dlx @tancommerce/create@alpha my-store --checkout
cd my-store
node scripts/prepare-cms.mjs
pnpm install
cp .env.example .env
# Edit .env with your local origin and Stripe test credentials.
set -a
source .env
set +a
pnpm run dev
```

Follow the generated README to configure the local environment. Checkout secrets stay on the server, and Stripe webhooks must reach the generated server handler with their original request body. The example does not configure seller payouts or a marketplace. Treat the generated checkout as an alpha integration example and verify its pinned core version and capabilities before using it beyond local evaluation.

The CLI refuses to overwrite a non-empty target directory. Choose a new or empty directory. The first development start seeds the demo catalog into a new local database.

## Version channel

Use the `@alpha` tag to select the current prerelease of the creator. The npm `latest` dist-tag can point to any published version, including a prerelease, but this project currently manages it separately. The core package version inside a generated project is pinned independently; follow that project's generated setup guide.

For core installation and integration requirements, see the [`tancommerce` README](https://github.com/TanCommerce/tancommerce/tree/main/packages/core#readme). For the CMS-native architecture behind the integration, see the [TanStack CMS ecommerce starter](https://github.com/TanStack/cms/tree/main/starters/ecommerce-storefront).
