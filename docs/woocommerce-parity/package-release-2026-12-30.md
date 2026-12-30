# Partial package release on 2026-12-30

[Release run 52794061060](https://github.com/TanCommerce/tancommerce/actions/runs/52794061060)
published `tancommerce@0.15.0`, `@tancommerce/create@0.2.3`,
`@tancommerce/flutterwave@0.3.4`, `@tancommerce/min-max-quantity@0.4.0`
and `@tancommerce/paystack@0.3.4`. The publish step returned HTTP 404 for
`@tancommerce/product-add-ons@0.2.0`. The verification job was skipped.
A subsequent public registry lookup found the five versions and no public
product-add-ons package. This does not establish the cause of the 404.
The private product-bundles package and starter are outside this release.

## Recovery

1. A scope maintainer checks the package name, organization access and npm
   publisher configuration. npm's [trusted publishing guidance](https://docs.npmjs.com/trusted-publishers/)
   describes the repository and workflow identity requirements. The local npm
   session returned 401, so account configuration could not be inspected.
2. If the package needs an initial authenticated publish, an authorized
   maintainer signs in through npm's supported authentication flow. Review the
   packed artifact from the release commit, including its exports and resolved
   dependencies, before publishing the intended version with public access.
   Keep credentials out of chat, logs and source control.
3. Configure or confirm the trusted publisher for
   `TanCommerce/tancommerce`, workflow `release.yml`. Verify a subsequent
   authorized release through the normal workflow. Do not republish versions
   already present in the registry.
4. Run `node scripts/audit-registry-packages.mjs` at the intended release
   commit. It checks each public workspace version and tarball integrity.
   A passing audit establishes registry availability and integrity against
   registry metadata. Host and provider verification remain separate.

The release workflow now runs the read-only audit after a failed publish job.
Its snapshot can include versions not yet released if the failure occurred
before publishing. Inspect the publish step and the tested commit to interpret
the result.
