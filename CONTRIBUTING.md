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
- Run focused tests for the change and `vp run ready`. Use `sh scripts/verify.sh pr origin/main` for the full local verification, including the changeset, package checks, and starter smoke tests. Pass the actual PR base ref or SHA if it differs from `origin/main`.
- Add a changeset with `pnpm changeset` when a publishable package needs a release note. CI checks changesets against the pull request base.
- Update the relevant README and generated starter templates when behavior or setup changes.

### Local CI checks

Use `sh scripts/verify.sh changeset <base>` to run just the changeset check after installing dependencies. Pass an up-to-date PR base ref or the exact base SHA used by CI. Both `changeset` and `pr` default to `origin/main`.

Run the PostgreSQL concurrency suite separately against a disposable PostgreSQL 16 database after preparing the workspace and installing dependencies:

```bash
TANCOMMERCE_TEST_POSTGRES_URL=postgresql://postgres:quantity-test@127.0.0.1:5432/tancommerce_test \
  sh scripts/verify.sh postgres
```

The GitHub PostgreSQL job calls the same mode. Use a database dedicated to tests because the suites write and reset test data.

### Git hooks and autofixes

Pre-commit runs Vite+ autofixes on staged files. Pre-push runs `vp check` and the workspace hygiene checks without applying fixes. Run `vp check --fix` when you want Vite+ to apply available formatting and lint fixes, then review `git diff`, rerun the affected tests, and stage the intended changes. For a smaller edit, pass the files or directories to fix.

Read [RESUME.md](RESUME.md) for architecture and upstream contribution guidance. Preserve server-owned prices, keep payment credentials out of CMS documents, and keep shopper and staff identities separate.
