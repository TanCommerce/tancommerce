# Package and documentation checks

The shared verification script runs Kiira against the core and quantity-extension
README examples and runs Publint against every publishable package after building.
The Kiira fixtures represent the host's CMS definition and shopper resolver. Run
`node scripts/check-package-quality.mjs` after `vp run build` to run these checks
alone. The packed-consumer check remains responsible for installing the tarballs,
importing their public entries and type-checking reachable declarations.

Kiira 0.8.0 was checked in workspace mode and against packed core and extension
artifacts with the prepared CMS peer. Both selected READMEs passed; replacing
`createTancommerceDefinition` with a nonexistent export failed. The snippets use
host-provided relative modules, whose resolution is not checked by this pilot.
Publint 0.3.25 passed all five publishable packages. A test package with `types`
after `import` in its export conditions failed Publint even though a strict
TypeScript consumer accepted the same package. Publint therefore checks a
manifest compatibility risk beyond the existing consumer compilation.

TanStack CMS's `scan-dangling-dts.mjs` scans built `.d.ts` files for broken
relative declaration imports. TanCommerce's packages emit `.d.mts`; the upstream
script as written would not scan them. Our strict consumer compile covers imports
reachable from public entries, but does not claim to inspect unreachable declaration
files. Revisit a separate scan if packages begin shipping additional declarations
outside those entry graphs.

## Advisory workspace audits

Run `vp run audit:sherif` and `vp run audit:knip` manually. They use pinned tool
versions through `pnpm dlx`, may need registry access, and are not CI gates.
Sherif's root-dependencies rule is disabled for the intentional `neon.ts`
configuration dependency; other violations of that broad rule are not detected.
The Knip configuration makes `neon.ts` and workspace scripts entry points,
includes generated route source, and excludes the separately installed docs site
and create test fixtures copied into generated apps. Audit those excluded paths
separately; do not use `--fix` or remove public exports solely on its output.
The configured trial still reported starter toolchain dependencies, planned
collection exports, and an intentionally aliased access export. These findings
need individual review before Knip can become a reliable gate.

## Link-check trial

A local-only Markdown link trial over `README.md`, `RESUME.md`, and
`docs-site/README.md` caught a link to a Git-ignored local spec, which has been
replaced with a tracked guide. The trial tool accepted a deliberately nonexistent
anchor and did not inspect TSX website links, so it is not a CI gate. A separate
literal check found all nine static fragment links in `docs-site/src/site.tsx`
had matching IDs; dynamic and external links were not verified. Use a checker
with tested anchor and TSX support before treating link coverage as complete.
