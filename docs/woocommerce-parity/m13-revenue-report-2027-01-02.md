# M13 saved-snapshot revenue report increment

## Reference and boundary

The comparison target is WooCommerce 11.4.2, released 2026-12-29. The tagged [Revenue query](https://github.com/woocommerce/woocommerce/blob/11.4.2/plugins/woocommerce/src/Admin/API/Reports/Revenue/Query.php) returns order count, items sold, total sales, coupons, coupon count, refunds, taxes, shipping, net revenue, and gross sales. The official [Analytics guide](https://woocommerce.com/document/woocommerce-analytics/) defines Gross Sales as product sale price multiplied by quantity, excluding refunds, coupons, tax, and shipping. It defines Net Sales as Gross Sales minus Returns and Coupons, and Total Sales as Gross Sales minus Returns and Coupons plus Taxes and Shipping. The [Revenue report guide](https://woocommerce.com/document/woocommerce-analytics/revenue-report/) documents date intervals, charts, period comparisons, performance indicators, and a sortable table.

This increment adds a staff-only `tancommerceGetRevenueReport` operation. It combines saved order-placement, pricing, coupon, tax, shipping, and confirmed refund snapshots by currency. It does not claim WooCommerce Revenue parity. It deliberately makes a currency total unavailable when source snapshots, refund allocations, or fee handling are incomplete.

## Accepted local scenarios

| Actor and action                                                                                                                                            | Expected result                                                                                                                                        |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Authorized staff query a store-local date range containing one saved USD order with 10,000 gross product units, a 1,000 coupon, 900 tax, and 2,000 shipping | USD totals are gross 10,000, returns 0, coupons 1,000, net sales 9,000, tax 900, shipping 2,000, and total sales 11,900.                               |
| A saved order has a confirmed product and shipping refund with separately recorded tax                                                                      | Product refund decreases Returns, while refunded shipping and tax decrease their own totals. The refund is tied to the original order placement range. |
| An order has an absent pricing snapshot, a fee, an unresolved refund, an amount-only refund, or marketplace refund allocation                               | The currency's monetary totals are unavailable and the corresponding incompleteness count is returned. The report does not display guessed zeroes.     |
| A staff identity is unauthorized, host discovery repeats an order or cursor, refund totals do not match components, or values exceed safe integer bounds    | The operation denies access or fails closed.                                                                                                           |

## Evidence state

| Stage                  | State                                                        | Evidence                                                                                                                                                                                                                                        |
| ---------------------- | ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Specified              | Passed for this bounded increment                            | This document, source-version references, acceptance rows, and explicit exclusions.                                                                                                                                                             |
| Implemented            | Core operation, pure builder, and starter screen implemented | `packages/core/src/revenue-report.ts`, `packages/core/src/order-administration-ops.ts`, and `packages/starter/src/routes/admin.revenue-report.tsx`. The host supplies tenant-scoped order discovery and core rechecks each order authorization. |
| Locally verified       | Passed for the changed report paths                          | The pure report and screen suites passed 7/7. The targeted staff operation test passed 1/1 with 98 unrelated order-administration tests skipped. Changed files passed `vp check`. The core package build and starter production build passed.   |
| Provider/host verified | Not established                                              | Local operation tests use the repository test host. No representative external host or payment provider is involved in this report.                                                                                                             |
| Merged                 | Not merged                                                   | The work is on a local main-based worktree and has not been pushed.                                                                                                                                                                             |
| Released               | Not established                                              | No package publication or clean released-consumer test is claimed.                                                                                                                                                                              |

## Remaining gaps that prevent a parity claim

- Report dates currently use order placement. WooCommerce's Analytics settings can select paid-date behavior, and WooCommerce dates confirmed refunds on the refund date. This implementation attributes confirmed refunds to the order's original placement range and cannot include refunds from older orders outside the selected placement range.
- There are no interval rows for empty dates, daily/weekly grouping, charts, metric selection, comparison periods, AOV, order drill-through, sorting, filters, CSV, or background export.
- Fee-bearing orders are explicitly incomplete. Only saved coupon discounts are supported, and an unallocated custom discount makes the snapshot incomplete.
- Marketplace refunds without a complete single-order component allocation make the currency total incomplete. This report is not a seller ledger, payout report, processor reconciliation, or proof that refunded funds moved.
- No WooCommerce executable reference fixture has yet been run against this scenario. The arithmetic shown above is a documented source-based example and a TanCommerce test fixture, not runtime output equivalence.
- Host authorization behavior is covered by local operation tests only. Representative-host behavior and released artifact verification remain outstanding.

This increment does not close REP-01, REP-02, M13, or the M08 WooCommerce core-parity gate.
