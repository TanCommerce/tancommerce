# Changesets

Versioning for `tancommerce` and publishable `@tancommerce/*` packages.

```bash
pnpm changeset
```

Pull request CI compares publishable package changes and changesets with the
pull request's base commit. Include a changeset describing the packages that
need a release. For a package-only change that does not need a release, use
`pnpm changeset --empty` to record that decision. Changes outside versionable
packages do not require a changeset.

The Changesets status check requires at least one changeset when versionable
packages change; reviewers should also check that every package requiring a
release is listed with the appropriate version bump. This check does not
version or publish packages.
