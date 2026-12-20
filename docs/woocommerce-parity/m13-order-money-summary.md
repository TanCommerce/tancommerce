# M13 order totals and recorded refunds

## Reference and scope

The baseline remains WooCommerce 11.3.2, tag commit aada54f1a9169e352e1bb32be99a5949dbafe6d7. The comparison source is the official [WooCommerce Analytics documentation](https://woocommerce.com/document/woocommerce-analytics/) and its [Revenue report reference](https://woocommerce.com/document/woocommerce-analytics/revenue-report/).

WooCommerce Revenue separates gross sales, returns, coupon discounts, net sales, taxes, shipping, and total sales. Its analytics returns are dated when the refund occurs. TanCommerce's current order record has a total amount and a recorded-refund total, without a complete immutable breakdown of product sales, coupons, tax, shipping, or refund-date adjustments. This slice is therefore an order-total summary, not a WooCommerce Revenue report.

## Implemented behavior

- The existing staff-only order status report now includes one summary row for each currency with paid, partially refunded, and refunded orders in the selected store-local placement-date range.
- The order total is the saved order amount in integer minor units. It can include tax, shipping, and fees. It is not WooCommerce gross sales.
- Recorded refunds are subtracted from the original order total for a derived balance. Refund amounts are grouped by the original order placement date because the current report query is date-bounded by placedAt.
- Failed, pending, authorized, and no-payment-required orders are excluded from amount aggregation. Orders remain present in the status counts.
- The report rejects per-order refund totals above the order amount and rejects unsafe aggregate totals. Currency rows are sorted deterministically and contain no order identifiers or customer data.
- The starter Orders screen displays totals by currency and labels refunds as recorded. A staff-entered offline refund does not establish that an external payment was returned.

## Acceptance evidence

| Scenario                                                                                                               | Expected result                                                                                                                        |
| ---------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Authorized staff requests a date range containing paid, partial-refund, full-refund, failed, and multi-currency orders | Status counts include authorized records. Money totals include only paid, partial-refund, and full-refund orders, grouped by currency. |
| One USD order is 4,600 minor units and has 1,200 recorded refund units                                                 | The summary reports 4,600 order amount, 1,200 recorded refunds, and 3,400 remaining after recorded refunds.                            |
| A refunded or partially refunded order belongs to a different host tenant                                              | The host list and per-order authorization prevent it from contributing to the report.                                                  |
| A record has a refund total above the order amount, or a per-currency aggregate exceeds safe integer bounds            | The whole report fails with a conflict instead of returning misleading totals.                                                         |
| Staff or shopper identity lacks the required order-read permission, or input has an invalid date interval              | No report is returned.                                                                                                                 |
| The selected date crosses a daylight-saving transition                                                                 | Existing store-time-zone conversion still uses the correct inclusive start and exclusive end instants.                                 |

## Evidence state

| Stage                  | State                             | Evidence                                                                                                                                                                                                                                                                            |
| ---------------------- | --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Specified              | Passed for this bounded increment | This document and the M13/REP capability descriptions in the approved WooCommerce 11.3.2 parity inventory                                                                                                                                                                           |
| Implemented            | Passed                            | Core aggregation, staff authorization reuse, starter validation and display, and a changeset in the M13 revenue-report branch                                                                                                                                                       |
| Locally verified       | Passed for changed report paths   | The focused Vite+ check reported no warnings, lint, or type errors. The core order-administration test file passed 30/30, and the starter admin-orders screen test file passed 11/11. Workspace build completed. Publint, declaration checks, hygiene, and docs-link checks passed. |
| Provider/host verified | Not established                   | No representative external host or provider account has been exercised for this report. Provider settlement, payout, and seller balances are outside the summary.                                                                                                                   |
| Released               | Not established                   | No package publication or clean-install verification of a released artifact has occurred.                                                                                                                                                                                           |

## Known limitations

- This does not implement WooCommerce gross sales, returns by refund date, coupon deductions, net sales, taxes, shipping, total sales, average order value, charts, CSV export, or stable source snapshots.
- A manually recorded offline refund is an operator record. It can be included in the refund total but does not prove funds moved.
- The amount is grouped by order placement date, including refunds. WooCommerce Analytics attributes refund adjustments to the refund transaction date.
- The order total can include tax, shipping, and fees. No product-only or tax/shipping breakdown is inferred.
- No provider payout, marketplace transfer, or seller-recovery outcome is calculated. The report must not be read as a seller payable or merchant settlement ledger.
- Historical orders without trustworthy placedAt values are not backfilled.
- This slice does not close REP-01, REP-02, REP-03, M13, or the M08 core parity gate. Local tests do not establish provider/host verification or released behavior.
