# `@tancommerce/create`

Scaffold a standalone TanStack Start storefront using the published TanCommerce packages. The CLI bundles catalog-only and checkout templates built from `packages/starter`. Use Node 22.18+, Git, npm, and pnpm.

## Catalog install (M01a)

Use the exact creator version verified for the M01a catalog profile. Its default template pins the catalog-only core release:

```bash
pnpm dlx @tancommerce/create@0.1.0-alpha.2 my-store
cd my-store
node scripts/prepare-cms.mjs
pnpm install
pnpm run dev
```

The default template installs `tancommerce@0.1.0-alpha.0`; CMS packages are built from TanStack CMS commit `41e86d5baadbfb75f15354a5ce45a790b9bb54e6` during preparation. This catalog profile was verified on 2026-12-14 and does not include checkout. Recheck registry tags and the CMS revision before adopting it for a new release.

## Checkout template release gate

The published creator alpha.2 offers a checkout template pinned to `tancommerce@0.1.0-alpha.1`. Its generated-project smoke failed on 2026-12-14 because a generic CMS read exposed a private order. The local candidate now pins `tancommerce@0.1.0-alpha.2` and has a patch changeset; the release workflow assigns its next version. Use the checkout template only after that new creator artifact is published and its published smoke and representative-host gates pass. Template availability alone does not establish provider or M01b acceptance.

```bash
pnpm dlx @tancommerce/create@alpha my-checkout --checkout
cd my-checkout
node scripts/prepare-cms.mjs
pnpm install
cp .env.example .env
# Fill in .env using the generated README, then load it into your shell.
pnpm run dev
```

The `latest` tag still points to alpha.0 for both creator and core; use explicit versions for repeatable checks and recheck tags before release. For local development of the creator, run these commands from the TanCommerce workspace root and choose a new or empty directory outside the workspace.

```bash
vp run --filter @tancommerce/create build
node packages/create/dist/index.mjs ../my-store
cd ../my-store
node scripts/prepare-cms.mjs
pnpm install
pnpm run seed:demo  # optional
pnpm run dev
```

The generated project includes its own setup guide and scripts.

Run `vp run --filter @tancommerce/create smoke` from the workspace after building the CLI to test its packed binary, standalone installation, and storefront.

## Local checkout candidate

The default template is catalog-only. To test a local core build instead of the published checkout version, build and pack the local core with pnpm, then explicitly select that tarball:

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

Run `vp run --filter @tancommerce/create smoke --registry-checkout` after publishing a core release that includes the checkout APIs to test the local creator against that published core. Run `vp run --filter @tancommerce/create smoke --published` after publishing the matching creator alpha to test the published creator and its checkout starter. Both use a Stripe fixture and do not make a real payment. The workspace verification uses `--candidate` so pull requests test the local core before release.

The `Published starter smoke` GitHub Actions workflow runs the latter check on demand. Run it after npm makes the new creator version available under the `alpha` tag.

For a local TLS recovery check, add `--guest-recovery --tls-recovery` and set `TANCOMMERCE_TEST_TLS_CERT`, `TANCOMMERCE_TEST_TLS_KEY`, and `NODE_EXTRA_CA_CERTS` to a locally trusted test certificate for `127.0.0.1` and its key. The test terminates TLS at a local proxy; it does not verify a public deployment or public certificate.

To also verify real Cloudflare email delivery, add `--live-mail` and set `TANCOMMERCE_SMOKE_EMAIL` to a controlled inbox, `TANCOMMERCE_SMOKE_FROM` to a sender on an enabled Cloudflare email domain, and `TANCOMMERCE_SMOKE_INBOX_PROOF` to the path of a private file that does not yet exist. The Cloudflare `cf` CLI must be authenticated with email-sending access. When prompted by the smoke, write the received message's plain text to that file with owner-only permissions; the smoke compares it with the app-generated message before redeeming the link. The file contains a recovery credential and must be removed after the test. This test sends real email to the specified inbox.

Add `--verify-shutdown` to the candidate smoke to require the production server to exit after SIGTERM without forced termination.
