# M07 — Merchant tax-policy setup

## Comparison reference

- **WooCommerce core baseline:** 11.3.2, tag `aada54f1a9169e352e1bb32be99a5949dbafe6d7`, frozen 2026-12-14.
- **WooCommerce documentation checked:** [Setting up taxes](https://woocommerce.com/document/setting-up-taxes-in-woocommerce/), observed 2026-12-20.
- **Compared settings:** tax calculation address basis, store tax address, inclusive or exclusive catalog price entry, line or subtotal rounding, catalog and cart/checkout display basis, single or itemized tax totals, and price suffix.
- **Upstream CMS reference:** TanStack CMS commit `41e86d5baadbfb75f15354a5ce45a790b9bb54e6`, pinned by this repository. The implementation uses the CMS operation registry, collection access checks, storage transaction and collection lock, `commitDocument`, and `@tanstack/cms-ui-react` `AdminShell`.

## Merchant outcome and boundary

Staff can configure the store's saved tax calculation and display policy from the starter's CMS admin at `/admin/tax-settings`. The screen stores values in the existing private `store_settings` collection and reuses the policy already consumed by catalog tax presentation and checkout tax calculations.

TanCommerce owns the shared setting contract and validated, revision-checked operation. The starter owns the staff form and navigation. TanStack CMS owns the host-authenticated staff session, operation dispatch, collection authorization, document validation, and configured storage adapter. A host remains responsible for its session/auth configuration and production storage deployment.

This increment configures the tax settings listed above. It does not determine whether a merchant has a tax obligation, select or update legal jurisdictions, source or calculate rates from a tax authority, or configure store currency. Merchants continue to manage tax classes and rates through their existing TanCommerce administration surfaces. The literal suffix does not support WooCommerce's dynamic price placeholders.

## Acceptance evidence

| Scenario                                                                                         | Expected result                                                                                                                                 | Evidence                                                                                                                                                  |
| ------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CMS admin opens the page with no saved values                                                    | WooCommerce-compatible policy defaults are shown, and the page is inside the native CMS admin shell.                                            | Specified / implemented / locally verified in `packages/starter/tests/tax-settings-screen.test.tsx` and `packages/core/tests/tax-settings-ops.test.ts`.   |
| Staff selects a tax basis, price basis, rounding mode, display rules, total grouping, and suffix | All eight private setting documents are saved in one transaction and returned in normalized form. No client-supplied price or rate is accepted. | Specified / implemented / locally verified in `packages/core/tests/tax-settings-ops.test.ts`.                                                             |
| Calculation basis is the store address and the address is missing                                | The admin can read the incomplete state and correct it. Checkout remains fail-closed until a valid two-letter country address is saved.         | Specified / implemented / locally verified in `packages/core/tests/tax-settings-ops.test.ts` and `packages/core/tests/store-checkout-tax-policy.test.ts`. |
| Two staff tabs save from the same revision                                                       | The first save succeeds. The later stale save returns a conflict and changes no settings.                                                       | Specified / implemented / locally verified in `packages/core/tests/tax-settings-ops.test.ts`.                                                             |
| Viewer, anonymous, agent, API-key, or collection-scoped caller attempts to read or save settings | The operation denies access before returning or mutating private settings.                                                                      | Specified / implemented / locally verified in `packages/core/tests/tax-settings-ops.test.ts`, including CMS-agent and API-key session contexts.           |
| Storage is read-only, batch, composite, or lacks collection locks                                | The write reports unsupported atomic storage and does not begin a transaction.                                                                  | Specified / implemented / locally verified for batch storage in `packages/core/tests/tax-settings-ops.test.ts`; other unsupported modes share the guard.  |
| Merchant changes only a display option                                                           | Checkout's financial quote version stays stable while the settings-screen version changes, preventing a lost update.                            | Specified / implemented / locally verified in `packages/core/tests/store-checkout-tax-policy.test.ts`.                                                    |

## Evidence state

| Stage                  | State                                  | Evidence                                                                                                                                                                                                                                                                                                                                                                 |
| ---------------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Specified              | Defined for this bounded M07 increment | This document and the frozen WooCommerce 11.3.2 comparison.                                                                                                                                                                                                                                                                                                              |
| Implemented            | Present in this worktree               | `taxSettingsOps`, the starter route, navigation entry, validation and changeset.                                                                                                                                                                                                                                                                                         |
| Locally verified       | Worktree checks pass                   | `vp check` passes across 516 files. Recursive tests pass with 912 core tests, 14 create tests, 230 starter tests, 60 Paystack tests, and 56 Flutterwave tests. The core suite skipped 24 tests and the starter suite skipped one. The core and starter builds pass. Publint passes for all five publishable packages, and the declaration scan is clean across 17 files. |
| Provider/host verified | Not established                        | Local PGlite and CMS test identities do not verify an external production host, merchant authentication, production database adapter, or tax authority integration. Tax provider verification is not applicable because this increment adds no tax provider.                                                                                                             |
| Released               | Not established                        | No package publication or clean installed-artifact verification.                                                                                                                                                                                                                                                                                                         |

## Claim limitations

- This is not complete M07 or WooCommerce core tax parity. It covers only the listed settings surface and the validation/write path.
- Tax-rate authoring/import, tax classes, tax jurisdiction rules, shipping tax-class policy, currency setup, checkout examples against live tax rules, and reporting remain separate work.
- Tax legal responsibility and provider availability remain host or merchant decisions. No tax calculation provider is configured by this screen.
- A local staff fixture does not verify a representative host's CMS identity mapping, account permissions, or production storage transaction guarantees.
- The setting version prevents lost updates across this screen. It is separate from the checkout quote version so display-only changes do not invalidate an otherwise identical financial quote.

## References

- [WooCommerce tax setup and tax options](https://woocommerce.com/document/setting-up-taxes-in-woocommerce/)
- [TanStack CMS UI and `createRoutes` integration](https://github.com/TanStack/cms/blob/41e86d5baadbfb75f15354a5ce45a790b9bb54e6/docs/api/cms-ui-react.md)
- [TanStack CMS operations registry](https://github.com/TanStack/cms/blob/41e86d5baadbfb75f15354a5ce45a790b9bb54e6/docs/mcp/operations-registry.md)
- [TanStack CMS authentication and collection access](https://github.com/TanStack/cms/blob/41e86d5baadbfb75f15354a5ce45a790b9bb54e6/docs/architecture/authentication.md)
- [TanStack CMS storage and transaction guidance](https://github.com/TanStack/cms/blob/41e86d5baadbfb75f15354a5ce45a790b9bb54e6/docs/architecture/storage.md)
