# Public demo deployment

This deployment uses a Cloudflare Worker and container so the starter's Node.js
CMS runtime can connect to Neon PostgreSQL. It is intended for a Stripe test-mode
demo, not a production shop. Configure the Worker secrets declared in
`cloudflare.config.ts` using a private JSON secrets file, including a dedicated
PostgreSQL database and Stripe test-mode webhook signing secret.

## Build and deploy

From the workspace root, build the starter with the demo banner, then copy its
output to the container build context:

```sh
VITE_TANCOMMERCE_DEMO=true vp run build --filter @tancommerce/starter
mkdir -p packages/starter/demo-deploy/output
cp -R packages/starter/.output/. packages/starter/demo-deploy/output/
cd packages/starter/demo-deploy
cf deploy --secrets-file /path/to/private-secrets.json
```

## Configure the demo

Docker must be running. The copied output and local secrets must not be committed.
The PostgreSQL database must be seeded separately with `vp run seed:demo` from
the starter, with the database environment variables loaded. Create a Stripe
test webhook at `/api/stripe/webhook` for the checkout session completed,
asynchronous success, asynchronous failure, and expired events. Do not reuse a
live Stripe key.

## Inventory reset

Cloudflare invokes the private reset hourly. It replenishes only the four seeded
in-stock variants up to their initial quantities, while preserving higher stock
and the intentionally sold-out mug variant. It uses the same Postgres document
locks as checkout, so active reservations remain effective. The reset requires
`TANCOMMERCE_DEMO_RESET_SECRET` and a Stripe test key; it is not a general store
inventory policy.
