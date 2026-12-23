# Stable package publication evidence — 2026-12-23

## Publication result

The TanCommerce Release workflow published version `0.1.0` for all five
packages listed below. The workflow completed successfully on `origin/main` at
`5a570378593492ff3c90c9adc0aad531c7dfd753` on 2026-12-23.

| Package                                                                                                | Published version | npm `latest` | Registry integrity                                                                                |
| ------------------------------------------------------------------------------------------------------ | ----------------- | ------------ | ------------------------------------------------------------------------------------------------- |
| [`tancommerce`](https://www.npmjs.com/package/tancommerce/v/0.1.0)                                     | `0.1.0`           | `0.1.0`      | `sha512-r6iQVpXC9pW91PoAS9MvXdUVYi12lKPDvl9evUsNUmLbA4OzvjdNF3A5sTnd8+QWoLUbha/trS3icxJJuotp7w==` |
| [`@tancommerce/create`](https://www.npmjs.com/package/@tancommerce/create/v/0.1.0)                     | `0.1.0`           | `0.1.0`      | `sha512-TCh7p3XWgul3PTDdhEhezy6scqTpbRtUrCSSsoknbpeqWzws5aCK+nHS+3faBVedISWg7NJNH4yxpsyKsgy1TA==` |
| [`@tancommerce/paystack`](https://www.npmjs.com/package/@tancommerce/paystack/v/0.1.0)                 | `0.1.0`           | `0.1.0`      | `sha512-RZH5wNElzVNYi0VGSzhddK3k2zpxy1zbnXvEFiUspa9rHeygGvmjOoycv737votI3txbY+IGdTEJ2WgSTyBs9A==` |
| [`@tancommerce/flutterwave`](https://www.npmjs.com/package/@tancommerce/flutterwave/v/0.1.0)           | `0.1.0`           | `0.1.0`      | `sha512-bHY+7F63A+mG/aWUi+F8jGzIA1yTGT0vcKflZw/lLv6ISVsr5YJWNA0b7bs4DBybncnBIwl6UzrR3wP+sxhfvA==` |
| [`@tancommerce/min-max-quantity`](https://www.npmjs.com/package/@tancommerce/min-max-quantity/v/0.1.0) | `0.1.0`           | `0.1.0`      | `sha512-YYqbKVRxoEmSeDtGzZ0yQpB0LMgMaYA06mawVnggV4QTUE4F4842PJINz6LDQSxnV1wHYAo8g2rEM7RKetnrCA==` |

The release workflow's successful publish job is recorded at [GitHub Actions
run 51295096430](https://github.com/TanCommerce/tancommerce/actions/runs/51295096430).
The separate historical `alpha` dist-tags still point to prerelease versions.
They do not change the `latest` tag or the version `0.1.0` artifacts.

## Clean-install limitation

Registry publication does not yet establish the parity contract's `Released`
evidence stage, which requires a clean install and relevant behavior tested
from the distributed artifact. Registry-only pnpm and npm consumer installs of
`@tancommerce/min-max-quantity@0.1.0` were attempted on 2026-12-23 and both
failed while resolving its required peer `@tanstack/cms-core@0.1.0`. pnpm
received `404` for that version from the public registry. npm reported
`ERESOLVE` with the peer at `undefined`. The same peer is declared by
`tancommerce@0.1.0` itself. A host that supplies the CMS package from a pinned
source may satisfy the peer, but that installation route was not tested here.

This is a package-availability limitation for registry-only consumers. Local
monorepo builds and tests use the checked-out TanStack CMS source and do not
prove installation or runtime behavior from npm. No released-behavior claim is
made until the published artifact and a supported way to provide its CMS peer
pass a clean-consumer check.

## Evidence captured

| Check                          | Result          | Evidence                                                                                                                                                   |
| ------------------------------ | --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Release workflow               | Passed          | [Run 51295096430](https://github.com/TanCommerce/tancommerce/actions/runs/51295096430), publish job succeeded                                              |
| Exact package versions         | Passed          | `pnpm view <package>@0.1.0 version dist.integrity peerDependencies --json` against npm on 2026-12-23                                                       |
| `latest` dist-tag              | Passed          | `pnpm view <package> dist-tags --json` returned `latest: 0.1.0` for all five packages                                                                      |
| Clean Min/Max consumer install | Blocked         | Both the pnpm and npm install commands for `@tancommerce/min-max-quantity@0.1.0` failed because peer `@tanstack/cms-core@0.1.0` is not resolvable from npm |
| Released behavior              | Not established | No exact-artifact behavior test can complete until the required CMS peer is resolvable                                                                     |
