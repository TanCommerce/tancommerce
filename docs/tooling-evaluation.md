# Package and documentation checks

TanCommerce mirrors TanStack CMS hygiene gates with Vite+ for lint/format:

| Tool           | Command               | Role                                                      |
| -------------- | --------------------- | --------------------------------------------------------- |
| Oxlint / oxfmt | `vp check`            | Lint and format (via Vite+)                               |
| Sherif         | `vp run test:sherif`  | Monorepo dependency hygiene                               |
| Knip           | `vp run test:knip`    | Unused files, exports, and dependencies                   |
| Kiira          | `vp run test:kiira`   | Type-check opted-in fences in root + package READMEs      |
| Docs links     | `vp run test:docs`    | Relative Markdown links and heading anchors               |
| Publint        | `vp run test:publint` | Publish manifest quality for non-private packages         |
| Dangling dts   | `vp run test:dts`     | Relative imports in built `.d.mts` / `.d.ts` declarations |

`vp run test:hygiene` runs Sherif, Knip, Kiira, and docs links. `vp run ready` builds the packages, then runs `vp check`, hygiene, and workspace tests. The full local `sh scripts/verify.sh` also checks the docs site, package exports, declarations, a packed consumer, and generated starters. CI runs docs checks and two core test shards in separate jobs, runs PostgreSQL race tests, and combines their results in the `ready` job. CI uses Node 22 and caches reusable package build tasks; tests still execute.

## Kiira

Root `README.md` uses `kiira.root.config.json` with `tsconfig.docs.json` and `defaultValidate: 'none'`. Opt fences in with `validate=type`. Package READMEs in `core`, `min-max-quantity`, `paystack`, `flutterwave`, and `starter` are checked against each package's types. Fixtures stub host-provided symbols.

## Knip

Knip is a gate. Planned catalog collections that are not yet registered in `tancommerceCollections` remain exported for upcoming phases; `knip.json` ignores export findings in `packages/core/src/collections/index.ts` only — remove that ignore as phases register them. Starter toolchain packages consumed by Vite/TanStack plugins are listed under `ignoreDependencies`. Do not `--fix` or delete public exports solely from Knip output without reviewing reachability.

Duplicate export `privateCommerceAccess` / `staffOnlyAccess` is intentional; Knip's duplicates rule is off.

## Docs links

`scripts/verify-links.mjs` checks relative links in root guides, package READMEs, `docs/**`, and `docs-site/README.md`. It resolves directory targets to `README.md` when present and verifies `#heading` anchors against GitHub-style slugs. External URLs and absolute site paths are not fetched. TSX in `docs-site` is outside this gate.

## Publint and dangling declarations

Publint runs against every publishable package after build. `scripts/scan-dangling-dts.mjs` walks `packages/*/dist` for `.d.mts` / `.d.ts` relative imports that would not resolve under bundler/node16/nodenext — the CMS script adapted for our emit shape.
