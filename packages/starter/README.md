# `@tancommerce/starter`

Local TanStack Start reference app for the TanCommerce catalog and platform-owned Stripe checkout. It installs `tancommerce` with the upstream CMS admin and PGlite storage.

From the workspace root, run with Node 22.18+, Vite+, Git, and pnpm.

```bash
vp run cms:prepare
vp install
vp run --filter tancommerce build
vp run --filter @tancommerce/starter seed:demo  # optional
vp run --filter @tancommerce/starter dev
```

With seed data, open `/` to see the Stoneware Mug with an in-stock variant and an out-of-stock variant. Under `/admin/content`, open **Product Variants** and change the price of `DEMO-MUG-SAND` from `2400` to `2900` cents. Keep **Published** checked, click **Publish changes**, and reload the storefront to see the new price.

With the current workspace version of TanCommerce, new demo variants are seeded with inventory tracking disabled; the slate mug is marked out of stock. Existing catalog records are preserved by the seed script and can be updated in the CMS admin. Generated starters pinned to the published catalog alpha need a release containing this feature before they support these settings.

Add a product image using the **Product image** field in the CMS. Published images appear on the storefront; products without an image show a placeholder. The demo seed includes a locally bundled mug image for new demo records and does not overwrite existing products.

For an empty catalog, use **Products** to create and publish a product, then **Product Variants** to link a published variant with a SKU, price, and inventory count. The demo seed preserves existing records when rerun. Stop the dev server before re-running it so the seed can open the local database.

The starter uses local demo staff auth in development. Provide real staff authentication before hosting it for editors. CMS admins can open **Checkout recovery** in the admin to review recorded payment events and retry failed settlement or stock allocation.

The host can pass `authorizeCheckoutRecovery` and CMS `roles` to `createStorefrontCms` to
grant recovery access to other staff. The pinned CMS admin navigation filters plugin links by
`content.read`, so granted staff without that permission can open `/admin/checkout-recovery`
directly. The recovery screen renders for that staff member without granting access to other CMS
content.

## Enable checkout

Checkout requires writable CMS PostgreSQL storage with atomic transactions and document locking.
The starter uses PGlite when `DATABASE_URL` is unset. For a hosted store, set
`DATABASE_URL` to a PostgreSQL connection string and `DATABASE_URL_UNPOOLED` to a
direct connection for schema migrations. The starter will use the CMS PostgreSQL
adapter. Retain the host's shopper identity resolver and configure CMS staff authentication.

This checkout is single-tenant and supports platform-owned sales. Tenant and seller isolation,
seller payment allocation, transfers, and refunds need dedicated implementation and verification
before a multi-tenant or marketplace host uses them. Future coverage must bind the tenant scope
across shopper and staff sessions, CMS operations, storage, webhooks, recovery, and audit records.

Copy the example file, fill in the values, and export them before starting the app.
From the workspace root:

```bash
cp packages/starter/.env.example packages/starter/.env
# Edit packages/starter/.env with your local origin and test credentials.
set -a
source packages/starter/.env
set +a
```

The `.env` file is ignored by Git. Start the app from the same shell so the server receives the
variables; the example file itself does not configure Stripe.

| Variable                     | Purpose                                                                                          |
| ---------------------------- | ------------------------------------------------------------------------------------------------ |
| `TANCOMMERCE_SITE_ORIGIN`    | Canonical storefront origin for Stripe returns and recovery links. Use HTTPS for guest recovery. |
| `DATABASE_URL`               | Optional PostgreSQL connection for hosted stores; leave unset to use local PGlite.               |
| `DATABASE_URL_UNPOOLED`      | Direct PostgreSQL connection for CMS migrations when the runtime URL is pooled.                  |
| `TANCOMMERCE_SHOPPER_SECRET` | Stable, randomly generated server secret of at least 32 characters for signed guest sessions.    |
| `STRIPE_SECRET_KEY`          | Stripe server key for the platform account. Use a test key for verification.                     |
| `STRIPE_WEBHOOK_SECRET`      | Signing secret for the same Stripe account's destination at `/api/stripe/webhook`.               |
| `TANCOMMERCE_RECOVERY_KEY`   | Separate stable, randomly generated server secret of at least 32 characters for guest recovery.  |

Subscribe the Stripe destination to `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, and `checkout.session.expired`. After adding an item, review the server-priced total at `/checkout`. The Stripe return opens the persisted status at `/checkout/result`, where the owner can explicitly cancel an unpaid session.

To enable delivery from `/checkout/recovery`, register your mail adapter in a server-only module loaded during CMS initialization.

```ts
import { setMailAdapter } from "tancommerce";
import { mailAdapter } from "./mail.server.ts";

setMailAdapter(mailAdapter);
```

The adapter sends to the address verified by Stripe. Use an inbox-capturing adapter for local tests. See the [checkout smoke test](https://github.com/TanCommerce/tancommerce/blob/main/packages/create/scripts/smoke.mjs) for replay, stock, and recovery scenarios.

For an app outside the monorepo, use the [scaffold CLI](../create/README.md).
The CLI's default published-alpha template is catalog-only; its explicitly selected local
candidate template includes checkout. The [candidate instructions](../create/README.md#checkout-candidate)
describe artifact identity and independent installation. Real Stripe test-mode settlement and a
retryable card decline have been verified in a fresh generated candidate; actual HTTPS guest
recovery and external mail delivery remain separate verification steps.
