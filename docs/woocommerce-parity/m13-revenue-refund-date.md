# M13 revenue refund-event dating

## Reference and boundary

This increment compares revenue reporting with WooCommerce 11.4.2, released 2026-12-29 and checked 2027-01-02. The official [Analytics documentation](https://woocommerce.com/document/woocommerce-analytics/) says refunds appear as negative amounts on the return date, include coupon discounts, and report refunded shipping and taxes separately. WooCommerce registers its Revenue report against the tagged [Orders Stats data store](https://github.com/woocommerce/woocommerce/blob/11.4.2/plugins/woocommerce/src/Admin/API/Reports/Orders/Stats/DataStore.php). Its `get_net_total` calculation subtracts tax and shipping from the refund total, supporting the report's separation of net returns from tax and shipping.

Revenue sale events retain the selected created, paid, or completed date basis. Recorded refund components are attributed to their saved refund event timestamp in the store time zone. A refund in range can therefore contribute to a report even when its source order predates the range. Refund-only rows do not add new orders, coupons, or gross sales. They subtract refunded item quantities and signed refund components on the refund event date. Net sales and total sales may be negative for a refund-only period.

WooCommerce 11.4.2's order stats data store writes a refund row's created date as its paid and completed date when the parent order has those dates. If the parent has no paid or completed date, the corresponding refund date is left empty so the refund and order stay excluded together from those date-basis reports. The report also records negative refunded product quantities on the refund row. TanCommerce now subtracts saved refunded item quantities on the refund event date. It leaves item counts unavailable when the refund evidence does not establish the returned product quantity.

## Executable date-basis comparison

Observed 2027-01-02 against WordPress 7.1 and WooCommerce 11.4.2 in a disposable runtime. The order contained one $30 product, was created on January 1, paid on January 2, and completed on January 3. A $9 product refund for one unit was recorded on January 4. Revenue was queried for January 1–4 with day intervals and each supported `date_type`.

For Date created, Date paid, and Date completed, WooCommerce reported one order, one sold item, $30 gross sales on the corresponding sale date. January 4 had zero orders, negative one item sold, $9 Returns, -$9 net revenue, and -$9 total sales. The four-day totals were one order, zero net items sold, $30 gross sales, $9 Returns, and $21 net revenue and total sales. This confirms that the refund event date remains January 4 across all three sale-date bases while the sale date follows the selected basis.

The core validates immutable refund ledger evidence. Authorized host discovery performs the selected sale-date scan and a separate refund-activity scan, deduplicates IDs, and reauthorizes each discovered order before reading it. The starter filters the second scan to orders with a positive refunded amount or a saved refund ledger. Saved item component amounts include the discounted refund value and item tax. Revenue separates the item's net return, refunded tax, and refunded shipping. Missing Stripe refund timestamps, pending or unknown provider outcomes, marketplace-level allocations, and unsupported refund components remain incomplete or unsupported. A direct provider test transfer or refund is not evidence for this report operation.

## Acceptance scenarios

| Scenario                                                                                                           | Expected result                                                                                                                                                       |
| ------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| An order is placed before the range and has a recorded item refund inside it.                                      | The operation discovers and authorizes the old order, reports the refund once in the event-date range, and reports zero new orders for the refund-only date.          |
| The sale and its recorded refund occur in different selected dates.                                                | Sale totals appear under the selected created, paid, or completed basis. Refund components appear only on their store-local refund event date.                        |
| An item, shipping, or tax refund is recorded in a refund-only period.                                              | Returns and applicable tax/shipping are subtracted in that period. Signed net and total sales reconcile to the saved components and can be negative.                  |
| A 3,000 item with a 300 coupon discount and 405 tax has one discounted unit refunded for 1,035, including 135 tax. | On the refund date, Returns is 1,035, Taxes is -135, Coupons is 0, Net sales is -900, and Total sales is -1,035. No order or gross sales is added on the refund date. |
| The same order is returned by sale-date and refund-activity discovery.                                             | The order is authorized and counted once. Duplicate IDs within one host page or repeated cursors fail closed.                                                         |
| A provider refund has no supported event timestamp or remains pending/unknown.                                     | It is never represented as a successful dated return. Affected totals remain explicitly incomplete when safe allocation cannot be established.                        |
| The host discovery callback fails, returns malformed data, or surfaces an order the staff member cannot read.      | The report does not return partial private totals. Existing per-order tenant and staff authorization remains in force.                                                |
| A refund ledger currency or amount disagrees with its order or saved components.                                   | The operation returns a controlled unavailable/conflict outcome and no partial report.                                                                                |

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

- Specified: the scenarios and boundaries above are recorded against WooCommerce 11.4.2.
- Implemented: core aggregation, authorized discovery, and starter behavior are committed and pushed to `origin/codex/m13-revenue-report-20270102`. They are not merged or released.
- Locally verified: focused core, starter, operation, host, screen, and CSV tests passed. `vp check` passed across 1,260 files. Repository hygiene and docs links passed. Local WooCommerce 11.4.2 runtimes verified partial and full tax-refund aggregates and separate sale/refund intervals on the UTC `date_paid` basis. A separate tagged runtime fixture with distinct created, paid, and completed dates confirmed the refund-day return and negative refunded-item count under each date basis. TanCommerce now subtracts saved refunded item quantities on the event date. Broader date-basis, time-zone, and coupon-filter coverage remain open.
- Provider/host verified: not established.
- Merged: not established for this revenue-report increment.
- Released: not established.

This increment does not close REP-02, M13, M08, or WooCommerce core parity. The executable reference comparisons are recorded in [WooCommerce 11.4.2 Revenue refund fixture](./woo-11-4-2-revenue-refund-fixture-2027-01-02.md) and the [coupon and Revenue runtime check](./m13-coupon-lookup-runtime-2027-01-02.md). Marketplace seller refund allocation and recovery, unsupported or missing provider timestamps, coupon analytics filters, refund-date timezone coverage, and broader formula/status/date coverage remain gaps. No production-readiness or volume claim is made.
