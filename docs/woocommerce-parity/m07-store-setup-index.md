# M07 — Store setup directory

## Comparison and boundary

- **WooCommerce reference:** core 11.3.2, frozen baseline revision 0.3, approved 2026-12-14. Relevant capabilities are ORD-007, ORD-008, ORD-015, ORD-017, and ORD-018.
- **Reference sources:** [WooCommerce settings](https://woocommerce.com/document/configuring-woocommerce-settings/) and [WooCommerce setup wizard](https://woocommerce.com/document/woocommerce-setup-wizard/).
- **Target:** `@tancommerce/starter` composes its setup page and plugin navigation with TanStack CMS `AdminShell`, CMS admin routes, theme tokens, and CMS collection permissions. Core retains existing settings operations and collection contracts. The host supplies shopper identity, mail delivery, credentials, and deployment policy.
- **CMS compatibility evidence:** local starter build used the CMS source build recorded at `.tanstack-cms/revision` (`41e86d5baadbfb75f15354a5ce45a790b9bb54e6`). TanStack CMS exposes package-mounted admin routes and plugin `adminNav`; the setup directory uses the existing AdminShell and filtered content editor.

## Acceptance evidence

| Scenario                                                                                         | Expected outcome                                                                                                                                            | Evidence state                                                                                                                 |
| ------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| CMS staff opens Store setup                                                                      | CMS AdminShell supplies navigation, auth denial, theme toggle, and the page lists supported commerce settings.                                              | Implemented; locally verified by starter build and `admin-store-setup-screen.test.tsx`.                                        |
| Staff opens shipping setup                                                                       | Shipping zones and methods open the CMS content editor filtered to the matching collection; CMS collection read/write rules continue to govern each action. | Implemented; local test checks both destinations and agent-visible names. A real role matrix is still open.                    |
| Staff opens tax and payment setup                                                                | Tax settings/rates and offline payments route to the existing screens. Provider links are described as read-only checks; credentials remain host supplied.  | Implemented; local destination test. Host credentials and permissions remain unverified.                                       |
| Staff opens store calendar, inventory display, or review policy                                  | Link opens the existing corresponding settings screen.                                                                                                      | Implemented; local destination test.                                                                                           |
| Merchant reviews host-owned setup                                                                | Store identity, general currency display, shopper account/privacy, and mail adapter requirements are explicitly identified.                                 | Implemented; local content assertion.                                                                                          |
| User without CMS `content.read` opens Store setup                                                | CMS AdminShell shows its access-required state and does not render the setup content or shipping links.                                                     | Locally verified through the pinned CMS auth provider and host fixture; a representative host role matrix is still unverified. |
| Merchant expects a resumable WooCommerce setup wizard or general store profile/currency settings | The starter marks these capabilities unavailable; no completion status or configuration is implied.                                                         | Implemented; local content assertion.                                                                                          |

## Evidence stages

- **Specified:** setup-directory scope and exclusions are recorded here against ORD-007/008/015/017/018.
- **Implemented:** starter route, navigation entry, theme-token styling, and CMS content links are present in the worktree.
- **Locally verified:** starter build, complete starter suite, and focused setup screen test pass. The test checks the nine setup destinations, each agent-visible action name, written host gaps, and CMS denial when `content.read` is absent. A browser preview confirmed the page renders in the CMS dark theme; linked shipping-list parity in both themes remains blocked by the upstream issue below.
- **Provider/host verified:** not established. No representative host account, deployment credentials, permission matrix, or real merchant configuration was exercised.
- **Released:** not established. No TanCommerce package release containing this route has been verified.

## Gaps that prevent an M07 or core parity claim

- This is a settings directory, not the resumable setup wizard in the WooCommerce reference.
- General store identity, default locale, and global currency display preferences have no starter settings contract. Product variants retain their own currency and there is no exchange behavior.
- Shopper registration, account recovery, privacy retention, and mail sender/delivery settings remain host responsibilities without merchant UI in this slice.
- The page offers existing CMS/Core settings; it does not define a complete least-privilege role matrix or verify every denial path in a representative host.
- The shipping links reuse the CMS content list. TanStack CMS issue [#84](https://github.com/TanStack/cms/issues/84) and PR [#81](https://github.com/TanStack/cms/pull/81) track its fixed-light content table in dark mode. The setup page uses CMS theme variables, but the upstream list fix is still required to claim both theme modes for the linked shipping editor at the pinned CMS revision.
- Local route checks do not establish hosted CI, post-merge verification, or released artifact behavior.

M07 remains partial. The setup directory improves discovery and states support boundaries; it does not close the WooCommerce setup, currency, account/privacy, communications, permission-matrix, upstream theme, or release gates.
