# M13 order and payment status report evidence

## Scope and reference

The comparison baseline is WooCommerce 11.3.2, tag commit `aada54f1a9169e352e1bb32be99a5949dbafe6d7`, as recorded in the approved parity baseline. Relevant references are the [official WooCommerce Analytics documentation](https://woocommerce.com/document/woocommerce-analytics/) and the [11.3.2 legacy report source directory](https://github.com/woocommerce/woocommerce/tree/11.3.2/plugins/woocommerce/includes/admin/reports). The approved source census covers its 14 PHP files and keeps those legacy reports distinct from the currently documented Analytics interface.

This implementation is a partial M13 increment for order status visibility. It does not close REP-01, REP-02, REP-03, M13, or the M08 core-parity gate.

## Implemented behavior

- `tancommerceGetOrderStatusReport` accepts inclusive store-local start and end dates and returns current order-status and payment-status counts.
- Date intervals are converted to UTC using the configured store time zone. The end is exclusive, including across daylight-saving transitions.
- Core staff authorization requires an authenticated human staff session with `content.read`, rejects agent and API-key sessions, and checks collection scope. The host supplies tenant-scoped order discovery and TanCommerce rechecks each order grant inside its storage transaction.
- New checkout attempts receive a server-created `placedAt` value. Zero-total, Stripe, other provider, and offline orders carry that value into the private order document. Clients cannot supply it through checkout input, and the CMS field is private.
- The starter host queries its public CMS storage API by `placedAt`. The starter Orders screen provides date inputs and shows the current status counts without returning customer email, payment references, or order-level details in the report response.
- The follow-up [order-money summary](./m13-order-money-summary.md) adds per-currency order totals and recorded-refund amounts for paid, partially refunded, and refunded orders. It labels both amounts by original order placement date and explicitly does not claim WooCommerce Revenue report parity.
- The follow-up [saved-order tax report](./m13-tax-report.md) groups original tax snapshots by saved rate ID, currency, and store-local order placement date. It does not subtract or group refunds by refund date and does not claim WooCommerce Analytics tax parity.
- Existing order administration continues to read records without a valid `placedAt`. The report returns an unavailable outcome when such a record is included by a host report query. The starter's range query naturally omits records without the field.

## Local acceptance evidence

The following focused checks passed in the main-based worktree on 2026-12-20:

- `node scripts/build.mjs --ready` passed. It built the workspace and passed formatting/type checks, hygiene, and all package suites. Results included 872 core tests, 212 starter tests, 14 creator tests, 60 Paystack tests, and 56 Flutterwave tests. Core had 24 skipped tests, starter 1 skipped test, and 2 core test files were skipped by the existing suite configuration.
- Core order administration tests passed 20/20, including tenant authorization, per-order reauthorization, PII/provider-reference redaction, invalid date rejection, DST boundaries, pagination validation, and legacy-order behavior.
- Starter order-administration tests passed 3/3, including inclusive-start and exclusive-end placement-time filtering through CMS storage queries.
- Starter admin-orders-screen and order-administration tests passed 9/9, including rendered date inputs, report counts, and sanitized order details.
- `node scripts/check-publint.mjs`, `node scripts/scan-dangling-dts.mjs`, and `node scripts/check-packed-consumer.mjs` passed. Creator starter smoke passed with both the published-package fixture and the local candidate package.
- A Stripe settlement test verifies that a captured payment order keeps the server-created checkout placement time.

Source-level tests establish local behavior only. No representative external host, live provider account, released package artifact, or production store was verified for this report.

## Remaining gaps and limitations

- The report counts orders and current statuses. It does not calculate gross/net sales, refunds, tax, shipping, product/category/coupon/customer/stock/download report families, or cost of goods and profit.
- There is no CSV export, stable source-snapshot identifier, deterministic export contract, chart/dashboard, or report-specific capability beyond staff order-read authorization.
- Historical orders without a trustworthy placement timestamp cannot be included. No migration/backfill is provided. Backfilling from mutable CMS `updatedAt` would misstate order dates and is unsupported.
- Custom hosts must apply both supplied date bounds to tenant-scoped order discovery. Local starter tests do not verify another host's authorization or query implementation.
- Provider verification is not applicable to counting already-persisted order records. Payment-provider webhooks and live transactions were not exercised as report acceptance evidence.
- Package publication and release verification have not occurred.

## Evidence state

| Stage                  | State                             | Evidence                                                                             |
| ---------------------- | --------------------------------- | ------------------------------------------------------------------------------------ |
| Specified              | Passed for this bounded increment | Approved parity baseline and implementation contract above                           |
| Implemented            | Passed                            | Core operation, private `placedAt` fields, starter storage adapter and Orders screen |
| Locally verified       | Passed                            | Focused tests and `vp check` listed above                                            |
| Provider/host verified | Not established                   | No representative external host or live provider verification                        |
| Released               | Not established                   | No package publication or clean-install evidence                                     |
