# Contributing to TanCommerce

Thank you for helping improve TanCommerce. Use [GitHub Issues](https://github.com/TanCommerce/tancommerce/issues) to report reproducible problems or discuss substantial changes. Focused fixes and documentation improvements can be proposed in a pull request.

## Set up the workspace

Install Git, Node.js 22.18 or newer, [Vite+](https://viteplus.dev), and pnpm. From the repository root, run:

```bash
vp run cms:prepare
vp install --frozen-lockfile
pnpm --dir docs-site --ignore-workspace install --frozen-lockfile
vp run ready
```

The CMS preparation step builds the pinned TanStack CMS revision. The documentation site has its own lockfile and dependencies. See the [starter guide](packages/starter/README.md) for running the local reference app.

## Prepare a pull request

- Describe the problem, the change, and how you verified it. Link any relevant issue.
- Run focused tests for the change and `vp run ready`. Use `sh scripts/verify.sh` for the full local verification, including package checks and starter smoke tests.
- Add a changeset with `pnpm changeset` when a publishable package needs a release note. CI checks changesets against the pull request base.
- Update the relevant README and generated starter templates when behavior or setup changes.

Read [RESUME.md](RESUME.md) for architecture and upstream contribution guidance. Preserve server-owned prices, keep payment credentials out of CMS documents, and keep shopper and staff identities separate.
