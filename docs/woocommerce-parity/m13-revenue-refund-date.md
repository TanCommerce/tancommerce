# M13 revenue refund-event dating

## Reference and boundary

This increment compares revenue reporting with WooCommerce 11.4.1, tag `1a45846da638c3de37a684554d5331a704df73e1`, checked 2027-01-02. The official [Analytics documentation](https://woocommerce.com/document/woocommerce-analytics/) describes returns as negative values on the date the return occurred. WooCommerce registers its Revenue report against the tagged [Orders Stats data store](https://github.com/woocommerce/woocommerce/blob/1a45846da638c3de37a684554d5331a704df73e1/plugins/woocommerce/src/Admin/API/Reports/Orders/Stats/DataStore.php), which is the source reference for metric composition and date behavior.

Revenue sale events retain the selected created, paid, or completed date basis. Recorded refund components are attributed to their saved refund event timestamp in the store time zone. A refund in range can therefore contribute to a report even when its source order predates the range. Refund-only rows do not add new orders, items sold, coupons, or gross sales. Item returns, refunded taxes, and refunded shipping are signed against the refund event. Net sales and total sales may be negative for a refund-only period.

The core validates immutable refund ledger evidence. Authorized host discovery performs the selected sale-date scan and a separate refund-activity scan, deduplicates IDs, and reauthorizes each discovered order before reading it. The starter filters the second scan to orders with a positive refunded amount or a saved refund ledger. Missing Stripe refund timestamps, pending or unknown provider outcomes, marketplace-level allocations, and unsupported refund components remain incomplete or unsupported. A direct provider test transfer or refund is not evidence for this report operation.

## Acceptance scenarios

| Scenario                                                                                                      | Expected result                                                                                                                                              |
| ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| An order is placed before the range and has a recorded item refund inside it.                                 | The operation discovers and authorizes the old order, reports the refund once in the event-date range, and reports zero new orders for the refund-only date. |
| The sale and its recorded refund occur in different selected dates.                                           | Sale totals appear under the selected created, paid, or completed basis. Refund components appear only on their store-local refund event date.               |
| An item, shipping, or tax refund is recorded in a refund-only period.                                         | Returns and applicable tax/shipping are subtracted in that period. Signed net and total sales reconcile to the saved components and can be negative.         |
| The same order is returned by sale-date and refund-activity discovery.                                        | The order is authorized and counted once. Duplicate IDs within one host page or repeated cursors fail closed.                                                |
| A provider refund has no supported event timestamp or remains pending/unknown.                                | It is never represented as a successful dated return. Affected totals remain explicitly incomplete when safe allocation cannot be established.               |
| The host discovery callback fails, returns malformed data, or surfaces an order the staff member cannot read. | The report does not return partial private totals. Existing per-order tenant and staff authorization remains in force.                                       |
| A refund ledger currency or amount disagrees with its order or saved components.                              | The operation returns a controlled unavailable/conflict outcome and no partial report.                                                                       |

## Evidence gates

| Stage                  | Required evidence                                                                                                                                                                         |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Specified              | This document, the pinned WooCommerce reference, event-date rules, explicit exclusions, and the host discovery contract.                                                                  |
| Implemented            | Core refund-event aggregation, signed period totals, authorized refund-activity discovery, starter host filtering, route schema, and user-visible report output.                          |
| Locally verified       | Core fixtures plus operation and starter tests proving an older order is discovered, authorized, attributed once, and reconciled. Failure and incomplete-evidence tests pass.             |
| Provider/host verified | A representative CMS host proves old-order discovery and tenant isolation. Provider-specific timestamp semantics are verified per provider before claiming that provider's refund parity. |
| Merged                 | A landed commit on `main` passes the required checks.                                                                                                                                     |
| Released               | Published package artifacts and a consuming host verify the released contract.                                                                                                            |

## Current evidence state

- Specified: the scenarios and boundaries above are recorded against WooCommerce 11.4.1.
- Implemented: candidate edits are in the local M13 worktree. They are not yet merged or released.
- Locally verified: `packages/core/tests/revenue-report.test.ts` passed 12/12. The targeted core operation and starter host discovery tests passed 2/2. The broader run of those files passed 130/131, with one newly added operation fixture initially missing a required manual-refund external reference; after correcting that fixture, both targeted new tests passed. The full targeted set should be rerun after final edits.
- Provider/host verified: not established.
- Merged: not established for this revenue-report increment.
- Released: not established.

This increment does not close REP-02, M13, M08, or WooCommerce core parity. Marketplace seller refund allocation and recovery remain separate. No production-readiness or volume claim is made.
