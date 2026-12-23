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

## Generated starter smoke

On 2026-12-23, `vp run --filter @tancommerce/create smoke` passed after the
starter's catalog test was changed to accept additive public variant fields.
The smoke used the local `@tancommerce/create` package at version `0.1.0`,
installed the published `tancommerce@0.1.0` artifact, prepared the pinned
TanStack CMS source revision `41e86d5baadbfb75f15354a5ce45a790b9bb54e6`, ran
the generated starter test, built the starter and served its catalog. This
verifies that local creator package with the npm core artifact and pinned CMS
source. The published `@tancommerce/create@0.1.0` artifact itself was not
retested. A patch changeset for the generated starter test is included in the
current pull request and will need its subsequent release artifact checked.

## Clean-install limitation

Registry publication does not yet establish the parity contract's `Released`
evidence stage, which requires a clean install and relevant behavior tested
from the distributed artifact. Registry-only pnpm and npm consumer installs of
`@tancommerce/min-max-quantity@0.1.0` were attempted on 2026-12-23 and both
failed while resolving its required peer `@tanstack/cms-core@0.1.0`. pnpm
received `404` for that version from the public registry. npm reported
`ERESOLVE` with the peer at `undefined`. The same peer is declared by
`tancommerce@0.1.0` itself. A host that supplies the CMS package from a pinned
source may satisfy the peer, and that route was exercised in the generated
starter smoke above.

This is a package-availability limitation for registry-only consumers. The
starter smoke provides limited behavior evidence for the published core with
the pinned CMS source. It does not verify the Min/Max or COGS target behaviors,
and does not test the published `@tancommerce/create@0.1.0` artifact.

## Evidence captured

| Check                               | Result          | Evidence                                                                                                                                                     |
| ----------------------------------- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Release workflow                    | Passed          | [Run 51295096430](https://github.com/TanCommerce/tancommerce/actions/runs/51295096430), publish job succeeded                                                |
| Exact package versions              | Passed          | `pnpm view <package>@0.1.0 version dist.integrity peerDependencies --json` against npm on 2026-12-23                                                         |
| `latest` dist-tag                   | Passed          | `pnpm view <package> dist-tags --json` returned `latest: 0.1.0` for all five packages                                                                        |
| Generated starter smoke             | Passed locally  | Local creator, published `tancommerce@0.1.0`, pinned CMS source, generated test and storefront build passed with `vp run --filter @tancommerce/create smoke` |
| Clean registry-only Min/Max install | Blocked         | Both pnpm and npm install attempts for `@tancommerce/min-max-quantity@0.1.0` failed because peer `@tanstack/cms-core@0.1.0` is not on npm                    |
| Released COGS and Min/Max behavior  | Not established | The starter smoke did not exercise either target behavior. The published creator artifact was not tested.                                                    |
