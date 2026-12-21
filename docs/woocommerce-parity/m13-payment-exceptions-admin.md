# M13 — Payment exception administration evidence

## Comparison basis and outcome

The approved WooCommerce core baseline is 11.3.2, tag commit `aada54f1a9169e352e1bb32be99a5949dbafe6d7`. The official WooCommerce System Status Report and logging documentation were reviewed on 2026-12-21. WooCommerce's status area covers environment and configuration diagnostics, logs, and scheduled actions. This TanCommerce increment covers a narrower operational task: staff review and acknowledgement of persisted paid-stock-unavailable exceptions in the single-store starter.

The increment does not provide a WooCommerce System Status report, general application or provider log browser, scheduled-action queue, diagnostics export, or a complete payment-support workflow. It does not close REP-02, M13, M08, or any WooCommerce parity gate.

## Merchant and staff outcome

Authorized starter staff can find paid orders whose inventory could not be fulfilled, review the recorded payment provider and notification state, page through results, and assign staff acknowledgement. Acknowledgement records the actor and timestamp while leaving the exception open. Existing recovery logic resolves it only after fulfillment succeeds.

The implementation uses TanStack CMS operations and session permissions, the public `AdminShell`, and the starter's shared `AdminDataTable`. TanStack CMS owns session and permission context, operation dispatch, and admin shell behavior. TanCommerce core owns payment-exception records and operations. The private starter wires the single-store order lookup and renders the screen. A host remains responsible for authenticated staff identity, storage configuration, and tenant scope. Multi-tenant hosts must provide tenant-scoped exception list and authorization callbacks.

## Accepted behavior and evidence

| Scenario                                                                                                 | Acceptance result                                                                                                               | Evidence                                                                                                                               |
| -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Authorized staff with `content.read` opens the page                                                      | The CMS admin shell and a bounded payment-exception table render.                                                               | Starter route browser check and screen tests                                                                                           |
| A paid order has a persisted `paid_stock_unavailable` exception                                          | The authorized order appears with provider, open status, timestamp, and recorded notification state.                            | Core operation integration test and UI fixture test                                                                                    |
| A viewer with read permission opens the page                                                             | They can inspect rows and pagination, with no acknowledgement control.                                                          | `payment-exceptions-screen.test.tsx`                                                                                                   |
| Publishing staff acknowledges an open exception                                                          | CMS records the staff actor and timestamp. The exception remains open until fulfillment recovery succeeds.                      | `payment-exception-admin-config.test.ts` and `payment-exceptions-screen.test.tsx`                                                      |
| A viewer attempts acknowledgement                                                                        | The operation denies it without revealing an authorized order result.                                                           | `payment-exception-admin-config.test.ts` expects HTTP 404                                                                              |
| An anonymous visitor, shopper, agent, API key, or out-of-scope collection session requests the operation | The operation denies access or returns no authorized order IDs.                                                                 | Core operation guards and starter authorization callback; targeted operation tests cover staff permission denial                       |
| The list operation is missing, malformed, or unavailable                                                 | The route displays an explicit unavailable state and does not present a partial result as complete.                             | Screen test                                                                                                                            |
| Notification status is shown as delivered or pending                                                     | It is presented as a recorded status only. It does not assert provider-side delivery, payment settlement, or movement of funds. | UI wording, operation result contract, and starter README                                                                              |
| Staff uses either CMS theme                                                                              | The native shell and table surface follow the selected CMS theme.                                                               | Local browser check on 2026-12-21; the table surface computed as `rgb(255, 255, 255)` in light mode and `rgb(23, 23, 23)` in dark mode |

Focused tests are `packages/starter/tests/payment-exception-admin-config.test.ts` and `packages/starter/tests/payment-exceptions-screen.test.tsx`. The screen suite also asserts that validated cursor search parameters reach the server loader as an object, protecting against the loader wiring defect found during the browser check. The complete starter suite passed 252 tests with 1 skipped on 2026-12-21. `vp check --fix && vp check` found no formatting, lint, type, or warning issues, and `vp run test:hygiene` passed Sherif, Knip, Kiira, and relative documentation-link checks. The starter production build passed and emitted the `admin.payment-exceptions` route chunk. The local browser verification showed the empty state because the development store had no exception records; a seeded row and acknowledgement were exercised through automated tests. Browser verification used the starter's local demo staff session and does not establish external-host identity or authorization.

## Evidence state

| Stage                  | State                                       | Evidence                                                                                                |
| ---------------------- | ------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Specified              | Defined for this bounded increment          | WooCommerce 11.3.2 documentation references and acceptance scenarios above                              |
| Implemented            | Complete for this increment, pending review | Starter route, navigation, single-store authorization wiring, README guidance, and focused tests        |
| Locally verified       | Passed on 2026-12-21                        | Full starter test suite, starter build, and local browser route and theme check                         |
| Provider/host verified | Not established                             | No external host, provider account, hosted database, or production identity configuration was exercised |
| Merged                 | Pending                                     | This increment has not been merged to `origin/main`                                                     |
| Released               | Not established                             | No package was published and no release artifact was verified                                           |

## Known limits

- Only persisted `paid_stock_unavailable` records are surfaced. Other payment, webhook, provider, fulfillment, configuration, or infrastructure failures are not covered by this screen.
- The screen does not expose WooCommerce-style logs, filters by log source or level, text search within logs, scheduled actions, job retries, system diagnostics, environment details, or a support report export.
- The default starter adapter is single-store. A shared-storage multi-tenant host must replace it with tenant-isolated listing and per-order authorization. This route alone does not establish tenant isolation in another host.
- A recorded `delivered` notification value is not a provider confirmation or proof that a customer received a message. Payment and payout status must continue to rely on existing provider verification and reconciliation paths.
- The browser check had no seeded exceptions. Non-empty rows and acknowledgement were verified by automated fixtures, not through an external host browser session.
- This is a partial M13 increment, not a claim of WooCommerce core parity or extension parity.

## References

- [WooCommerce System Status Report](https://woocommerce.com/document/understanding-the-woocommerce-system-status-report/), reviewed 2026-12-21.
- [WooCommerce logging in WooCommerce](https://developer.woocommerce.com/docs/best-practices/data-management/logging/), reviewed 2026-12-21.
- [TanStack CMS actor model at the pinned revision](https://github.com/TanStack/cms/blob/41e86d5baadbfb75f15354a5ce45a790b9bb54e6/docs/architecture/actors.md).
- [TanStack CMS operations registry at the pinned revision](https://github.com/TanStack/cms/blob/41e86d5baadbfb75f15354a5ce45a790b9bb54e6/docs/mcp/operations-registry.md).
- [TanStack CMS React UI API at the pinned revision](https://github.com/TanStack/cms/blob/41e86d5baadbfb75f15354a5ce45a790b9bb54e6/docs/api/cms-ui-react.md).
