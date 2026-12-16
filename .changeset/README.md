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
release is listed with the appropriate version bump. Changeset-generated
version PRs are exempt because they consume the changesets.

## Releases

The repository is in Changesets prerelease mode. After CI succeeds on the
current `main`, the release workflow opens or updates a draft version PR. It
accumulates changesets, updates versions and changelogs, and refreshes the
lockfile. Review and merge that PR to release. The resulting `main` commit must
pass CI before the workflow builds and packs the selected packages, publishes
them using npm trusted publishing, and creates tags and GitHub releases.

Prereleases use the `alpha` npm tag. The existing `latest` tag is not promoted
by this workflow. Exiting prerelease mode and promoting a stable version is a
separate release decision. Paystack and Flutterwave are included in the
experimental marketplace alpha with the compatible core APIs. Keep both
providers on the `alpha` tag while account-specific payment and seller evidence
remains open. The starter application is private and is not published. The
creator and quantity extension publish independently under the alpha tag.

The release workflow is `.github/workflows/release.yml`; trusted publisher
settings must identify GitHub owner `TanCommerce`, repository `tancommerce`,
and workflow filename `release.yml`, with npm publish allowed. Configure trust
for each publishable package in its npm settings or with `npm trust github`.
Packages must exist on npm before their settings can be configured. New trust
configurations expire unless used for a successful publish within two days.
For a new package, publish its first real alpha artifact from an authorized npm
maintainer session, then configure trusted publishing before the next release.
This bootstraps publishing only and does not establish provider-account
acceptance. Do not publish placeholder packages merely to configure trust.
GitHub Actions must also be permitted to create pull requests in repository
settings.

GitHub's default Actions token does not trigger ordinary PR events when it opens
the version PR, so the version job dispatches CI for its branch explicitly.
CI on the eventual merge to `main` remains required before publishing. A failed
release workflow can be retried after resolving its cause.
