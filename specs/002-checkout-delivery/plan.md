# Implementation Plan: Fresh Storefront Checkout Delivery

## Summary

Deliver the existing checkout in a generated storefront and prove it using a locally packed core candidate in an independent project. Keep the current catalog-only published-alpha path truthful until a release is authorized. Use public CMS seams, preserve the original checkout guarantees and record simulated versus real-provider evidence separately.

## Technical Context

- TypeScript, TanStack Start and CMS, Vite+ and pnpm; Node 22 in CI.
- Core `tancommerce`, `@tancommerce/create`, and `@tancommerce/starter`; pinned CMS `41e86d5baadbfb75f15354a5ce45a790b9bb54e6`.
- Storage must support atomic transactions for checkout state in the same adapter; test PGlite and the existing disposable PostgreSQL option.
- Stripe test-mode hosted Checkout and signed raw-body webhook; deterministic provider fixtures for repeatable error, retry and concurrency tests.
- Host-managed shopper identity and injected mail; CMS staff identity is distinct. Local secret configuration stays server-side.
- Candidate artifact must work without registry publication. CMS preparation currently assumes a registry version and must support the chosen local artifact path.

## Constitution Check

I: Use public CMS definitions and operations; exercise transport authorization, errors and typed client as well as the actual starter client. Preserve host identity, routes, data and migrations. II: Keep definition entry free of engine/server dependencies. III: server-calculated integer minor-unit prices, no FX. IV: trusted operations, raw signed webhooks, idempotent/recoverable effects. V: shopper ownership and generic CMS privacy; single-tenant only. VI: red-green tests at public seams for each behavior slice. Recheck all gates after implementation.

## Project Structure

### Documentation

`spec.md`, `research.md`, `data-model.md`, `contracts/`, `quickstart.md`, `tasks.md`; overall inventory is `../parity-roadmap.md`.

### Source Code

- `packages/create/scripts/build-template.mjs` and `prepare-cms.mjs`: artifact construction and CMS preparation.
- `packages/create/scripts/smoke.mjs` and `packages/create/tests/`: independent artifact and generator tests.
- `packages/starter/`: checkout routes, server session, configuration and application validation.
- `packages/core/`: public commerce definition/runtime contracts and existing checkout/host tests.

## Implementation Approach

1. Add a deterministic local candidate path that accepts an exact packed core artifact without rewriting the published registry version or relying on workspace links. Verify artifact identity and CMS preparation in an isolated project.
2. In vertical red-green slices, make generated checkout include necessary files, routes, definition/runtime wiring, environment example and server configuration. Keep a distinct published-alpha catalog smoke until a checkout-capable package is intentionally released.
3. Exercise generated app via public interfaces for identity isolation, pricing, reservations, retry, webhook and guest recovery. Reuse existing behavior rather than duplicating commerce logic in the starter.
4. Verify a representative existing host, typed CMS client and actual generated starter transport; include real test-mode Stripe and captured mail where configured. Record blockers honestly.
5. Run `vp run ready` and relevant clean-artifact smoke, then review task markers and document exact evidence. No publishing or remote deployment is authorized.

## Complexity Tracking

No constitution exception is planned. Local candidate installation and the separately maintained alpha smoke are required because the published alpha cannot supply checkout.
