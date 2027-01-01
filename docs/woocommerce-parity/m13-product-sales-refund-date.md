# M13 product sales refund-date attribution

## Reference and boundary

The target is WooCommerce 11.4.1, tag commit `1a45846da638c3de37a684554d5331a704df73e1`. The official [Analytics and Sales Reports guide](https://woocommerce.com/document/woocommerce-analytics/) says returns appear as negative values on the date the return occurred. The tagged [Products data store](https://github.com/woocommerce/woocommerce/blob/1a45846da638c3de37a684554d5331a704df73e1/plugins/woocommerce/src/Admin/API/Reports/Products/DataStore.php) writes refund product quantities and net revenue as negative lookup rows dated with the refund order's creation time.

Before this increment, TanCommerce subtracted all recorded item refunds from the original order-placement cohort. Product, category, variant, and their time-series reports now place each recorded product-item refund on its recorded refund timestamp in the store time zone. New-order counts remain attributed to order placement. Existing order date type and status scope remain unchanged.

Core owns saved-ledger validation and arithmetic. TanStack CMS owns staff identity, collection authorization, and storage. The starter continues to use the existing report operation and native CMS admin primitives. No provider owns this calculation. Marketplace refunds, refund shipping and tax, configurable WooCommerce date types, and historical rows without a usable refund timestamp remain separate gaps.

## Acceptance scenarios

| Scenario                                                                                                                           | Expected result                                                                                                                           |
| ---------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| An eligible order is placed in January and a recorded product refund is timestamped in February.                                   | January reports the original sale. February reports the negative refunded units and product net amount, and does not count a new order.   |
| A sale and its complete product refund occur within one selected range.                                                            | The report nets the refunded product units and product net amount to zero for that range.                                                 |
| Two partial refunds occur on different local dates.                                                                                | Each negative item and net amount is attributed once to its own refund date. Totals reconcile with the immutable saved refund components. |
| A refund affects only shipping, fees, or tax.                                                                                      | Product units and product net sales are unchanged.                                                                                        |
| A refund timestamp crosses a UTC day boundary or a daylight-saving transition.                                                     | The refund is grouped by its store-local calendar date and local hour.                                                                    |
| A refund is pending, unknown, failed, amount-only, or missing a trustworthy date.                                                  | It is not reported as a successful return. The affected report is marked incomplete where an eligible event cannot be allocated safely.   |
| A recorded refund has malformed components, a duplicate identity, a mismatched currency, or exceeds remaining item quantity/value. | The report returns a controlled unavailable result and no partial totals.                                                                 |
| A refund belongs to an order placed before the report's start date.                                                                | Authorized discovery still finds the order and includes only its recorded refund events inside the requested range.                       |
| Host discovery fails, repeats a cursor or order, or yields an order the staff member cannot read.                                  | The operation fails closed or excludes the independently unauthorized order without exposing private order data.                          |
| A selected report includes refunds in daily, hourly, product, variant, category, comparison, and CSV output.                       | Every output uses the same signed return attribution and reconciles to the same saved ledger.                                             |

## Evidence gates

| Stage                  | Required evidence                                                                                                                                                                                                                  |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Specified              | This document, the versioned WooCommerce sources above, explicit event-date and exclusion rules, and documented host discovery behavior.                                                                                           |
| Implemented            | Core report aggregation and authorized operation, starter output validation and rendering, and changeset metadata.                                                                                                                 |
| Locally verified       | Deterministic core and starter fixtures for date boundaries, split refunds, cross-period attribution, signed summaries, filters, CSV, authorization, and malformed or incomplete ledgers.                                          |
| Provider/host verified | A representative CMS host proves discovery of older orders with in-range recorded refunds and tenant isolation. Provider-specific refund timestamps are checked only for providers with supported, verified refund lifecycle data. |
| Merged                 | The exact PR merge commit and required merge-queue checks pass on that commit.                                                                                                                                                     |
| Released               | A published package and consuming host verify the released behavior. A release workflow with skipped publication jobs does not count.                                                                                              |

## Current evidence state

- Specified: the reference, date rules, exclusions, and acceptance scenarios above are recorded.
- Implemented and merged: [PR #779](https://github.com/TanCommerce/tancommerce/pull/779) merged as `b2ee0b1bed0c91b3f7afa98d550c4d9fd92c7612` on 2027-01-01. Its merge-group CI, CodeQL, and GitHub Actions security workflows passed.
- Locally verified: `vp check`, relative-link validation, the focused core and starter report suites, and the complete product-sales report test file passed. CI also passed the core test shards, starter tests, starter smoke, workspace verification, and changeset checks.
- Provider/host verified: not established. A representative CMS host has not yet demonstrated older-order discovery and tenant isolation with an in-range refund. No live provider refund was used as evidence for this report behavior.
- Released: not established. The changeset is pending release and no consuming released host was verified.

## Limitations and open gaps

- Product sales continue to use the configured TanCommerce order-placement basis for new-order events. WooCommerce Analytics date types remain a separate parity gap.
- Refunds without an immutable usable event timestamp cannot be reconstructed from current catalog or order state and must remain explicitly incomplete or unsupported.
- This increment covers single-store product refund allocations. Marketplace refund allocation remains separate.
- No latency or volume target is established. A full-history discovery strategy must remain bounded by host pagination, fail closed, and be measured before any production-readiness claim.
- This increment alone does not close REP-02, M13, the M08 core-parity gate, or WooCommerce core parity.
