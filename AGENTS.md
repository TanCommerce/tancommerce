# AGENTS — TanCommerce monorepo

## Product

TanCommerce is the commerce layer for TanStack CMS (DashCommerce : EmDash :: TanCommerce : TanStack CMS).

- Native Stripe-first checkout
- Main package `tancommerce` and companion packages under `@tancommerce/*`
- Read [`RESUME.md`](./RESUME.md) before phase work for the upstream integration and contribution rules.

## Tooling

- **Vite+** (`vp`) + **pnpm** — oxlint + oxfmt via `vp check`
- Check: `vp check`
- Hygiene (CMS-aligned): `vp run test:hygiene` — Sherif, Knip, Kiira, docs links
- After build: `vp run test:publint` and `vp run test:dts` (or `node scripts/check-package-quality.mjs`)
- Test: `vp run -r test`
- Build: `vp run -r build`
- Ready: `vp run ready` (check + hygiene + tests)

## Architecture

- Definition/runtime split: `tancommerce/definition` vs `tancommerce`
- Collections live in CMS shapes; money-moving logic in future `defineOp`s
- Payment providers: registry in `tancommerce/payment-provider`; Stripe in core; others register on import
- Mail: inject via `setMailAdapter` — no hard ESP dependency

## Do not

- Trust client-sent prices
- Put Stripe secret keys in CMS documents
- Stage checkout writes into the agent review queue
- Import server engine code into the definition entry
- Add GitTech bootstrap / worktree machinery unless the maintainers ask
