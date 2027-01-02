# M14 Min/Max order-value tax basis

The [WooCommerce Min/Max Quantities guide](https://woocommerce.com/document/minmax-quantities/)
reviewed on 2026-12-29 describes order-value limits using product taxes by
default, before coupon discounts, excluding shipping. The licensed extension
artifact and version approval remain outstanding.

## Boundary

The extension accepts an optional server-owned `resolveOrderValue` callback.
It must return one tax-inclusive, pre-discount merchandise amount per cart
variant in the item's currency, in minor units. The host owns tax policy,
catalog tax classes, exemptions, destination selection and rounding. The
callback receives owner-scoped checkout and billing destinations during checkout.
Cart mutations do not supply a destination. The host must choose a store-base
estimate or return `null` when it cannot price the cart. Enabled value limits
fail closed without valid amounts. Quantity-only rules do not require a resolver.

The starter's `createCmsMinMaxOrderValueResolver` uses the same CMS tax
calculator and store settings as checkout. It reads published product tax
profiles and rates, excludes shipping and coupons, and uses the shop tax
address for the cart estimate. Hosts with custom tax policy callbacks must
supply the same overrides as checkout.

Core supplies the current cart destinations to validation. The extension checks
row identity, uniqueness, currency and safe integer amounts. Excluded products
remain excluded from value totals. Resolved values participate in the quote
version so a changed tax calculation requires review.

## Verification

The [CMS integration test](../../packages/core/tests/min-max-integration.test.ts)
uses the core tax calculator with a synthetic 10% rate. It exercises a
pre-discount value boundary, excluded products, checkout destination forwarding,
tax changes and missing or duplicate results. Rule tests cover currency and
unsafe amounts. This verifies a host-provided tax calculation in the test host.
The [starter test](../../packages/starter/tests/checkout-proxy.test.ts)
verifies the CMS-backed resolver with different base and billing rates and a
trusted exemption. Production tax policies and licensed WooCommerce execution still require
independent verification. A host resolver must be checked against the host's
actual checkout tax calculation before claiming parity.

## Isolated candidate consumer

On 2026-12-29 the Min/Max candidate consumer passed with a locally packed
extension and a disposable core archive whose manifest simulated the pending
0.15.0 release from the current changeset plan. The script checks the actual peer range with npm and runs a
tax-free host fixture. It records archive hashes in its output. The simulated
manifest does not establish a published release or registry-only installation.

Run `node scripts/woocommerce-parity/verify-minmax-published-consumer.mjs --candidate`
after building the workspace. The script uses the prepared CMS revision
recorded in its source.

## 2027-01-02 isolated candidate recheck

From the clean main-based worktree at `2ec35b89e267401a42d54b61e65f57e692a3177d`,
`vp run cms:prepare`, `vp install --frozen-lockfile`, the core and Min/Max
package builds, and the four focused Min/Max/starter test files passed. The tests
reported 29 passed and 7 skipped. The isolated candidate consumer then installed
locally packed packages and passed its 12 checkout and public-guidance scenarios.
It checked TanCommerce `0.18.0`, Min/Max `0.4.0`, and the prepared CMS `0.1.0`
against CMS revision `41e86d5baadbfb75f15354a5ce45a790b9bb54e6`.

This is local candidate evidence only. It does not establish a registry-only
consumer, a released artifact, licensed WooCommerce Min/Max execution, approval
of the complete extension inventory, or full M14 parity.

## Post-merge main recheck on 2027-01-02

After PR #783 merged, the same focused tests and isolated candidate consumer
were rerun from `origin/main` at `9e209455e13745970dfd40961afc1b617dfc9a86`.
The 29 passing and 7 skipped focused tests remained unchanged. All 12 candidate
consumer scenarios passed again for TanCommerce `0.18.0`, Min/Max `0.4.0`, and
CMS `0.1.0`. The TanCommerce candidate archive SHA-256 was
`77c15c6c049a616aacb392547af78c5e84b1b02bdd3d3dc14a507bc188acf0ff`.

The consumer remains a locally packed candidate. Public registry installation,
licensed WooCommerce execution, independent inventory approval, and full M14
parity remain unverified.
