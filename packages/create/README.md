# `@tancommerce/create`

Scaffold a standalone TanStack Start storefront using the published TanCommerce catalog alpha. The CLI bundles the template built from `packages/starter`. Use Node 22.18+, Git, npm, and pnpm.

The package is published on npm. Create a storefront in a new or empty directory:

```bash
npm create @tancommerce@latest my-store
cd my-store
node scripts/prepare-cms.mjs
pnpm install
pnpm run seed:demo  # optional
pnpm run dev
```

As of 12 December 2026, `latest` points to `0.1.0-alpha.0` and `alpha` to `0.1.0-alpha.1`. Both published generator versions use a catalog-only template pinned to `tancommerce@0.1.0-alpha.0`. The generated project includes its own setup guide and scripts. Check npm tags before installing.

To use the local build, run these commands from the TanCommerce workspace root and choose a new or empty directory outside the workspace.

```bash
vp run --filter @tancommerce/create build
node packages/create/dist/index.mjs ../my-store
cd ../my-store
node scripts/prepare-cms.mjs
pnpm install
pnpm run seed:demo  # optional
pnpm run dev
```

Run `vp run --filter @tancommerce/create smoke` from the workspace after building the CLI to test its packed binary, standalone installation, and storefront.

## Checkout candidate

The published `tancommerce@0.1.0-alpha.0` and the default template are catalog-only. To test the current checkout without publishing, build and pack the local core with pnpm, then explicitly select that tarball:

```bash
vp run --filter tancommerce build
vp run --filter @tancommerce/create build
CANDIDATE_DIR="$(mktemp -d)"
pnpm --dir packages/core pack --out "$CANDIDATE_DIR/tancommerce.tgz"
node packages/create/dist/index.mjs ../my-checkout-store --core-tarball "$CANDIDATE_DIR/tancommerce.tgz"
cd ../my-checkout-store
node scripts/prepare-cms.mjs
pnpm install
```

The generated `package.json` identifies the selected absolute `file:` artifact. Keep the tarball for reinstalling and use a digest such as `shasum -a 256 "$CANDIDATE_DIR/tancommerce.tgz"` to record its identity. Follow the generated README and `.env.example` for the server-only secrets, storage, Stripe test-mode webhook and mail adapter. The candidate is single-tenant and supports platform-owned payments; it is not a published release or a marketplace.

After building, `vp run --filter @tancommerce/create smoke --candidate` tests a fresh generated candidate. Add `--late-payment` for the stock exception, `--guest-recovery` for captured-mail recovery, `--missing-config` for the production secret check, or `--transport-parity` for the typed CMS client comparison. `--reuse-cms` speeds local debugging by copying prepared packages at the pinned revision; omit it when verifying clean CMS preparation. By default, the recovery fixture simulates a canonical HTTPS origin and mail delivery rather than testing real TLS or an email provider.

For a local TLS recovery check, add `--guest-recovery --tls-recovery` and set `TANCOMMERCE_TEST_TLS_CERT`, `TANCOMMERCE_TEST_TLS_KEY`, and `NODE_EXTRA_CA_CERTS` to a locally trusted test certificate for `127.0.0.1` and its key. The test terminates TLS at a local proxy; it does not verify a public deployment or public certificate.

To also verify real Cloudflare email delivery, add `--live-mail` and set `TANCOMMERCE_SMOKE_EMAIL` to a controlled inbox, `TANCOMMERCE_SMOKE_FROM` to a sender on an enabled Cloudflare email domain, and `TANCOMMERCE_SMOKE_INBOX_PROOF` to the path of a private file that does not yet exist. The Cloudflare `cf` CLI must be authenticated with email-sending access. When prompted by the smoke, write the received message's plain text to that file with owner-only permissions; the smoke compares it with the app-generated message before redeeming the link. The file contains a recovery credential and must be removed after the test. This test sends real email to the specified inbox.

Add `--verify-shutdown` to the candidate smoke to require the production server to exit after SIGTERM without forced termination.
