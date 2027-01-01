# M13 saved-order report reconciliation

## Reference and scope

WooCommerce 11.4.1 is the approved core comparison target. The official [Analytics guide](https://woocommerce.com/document/woocommerce-analytics/) describes the report families and report totals. This evidence covers one shared saved-checkout fixture across TanCommerce product sales, coupon sales, shipping revenue, and tax report builders. It is a bounded local reconciliation scenario, not a complete Analytics inventory or a WooCommerce runtime comparison.

The fixture records one USD order with 1,000 minor units of merchandise, a 100-unit coupon allocated to that line, 250 units of pre-tax shipping, 90 units of product tax, and 25 units of shipping tax. Its saved payable amount is 1,265. Each report consumes the same order snapshot and store-local order date.

## Acceptance scenario

| Actor and action                                                     | Expected result                                                                                                                                                                                                                                                                                                                           |
| -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A reviewer runs the shared fixture through all four report builders. | Product net sales are 900, coupon discount is 100, net shipping revenue is 250, and tax is 115. Currency remains USD in each report. Product net sales plus shipping revenue plus tax equals the saved payable amount of 1,265. Merchandise before discount minus the coupon plus shipping and tax also equals that saved payable amount. |

## Evidence state

| Stage                  | State                                          | Evidence                                                                                                                                          |
| ---------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Specified              | Complete for this scenario                     | Fixture values and expected report outputs are recorded above.                                                                                    |
| Implemented            | Covered by existing report builders            | `buildProductSalesReport`, `buildCouponSalesReport`, `buildShippingRevenueReport`, and `buildOrderTaxReport` consume the saved checkout snapshot. |
| Locally verified       | Passed                                         | `vp test packages/core/tests/report-reconciliation.test.ts --maxWorkers=1` passed one test on 2027-01-01.                                         |
| Provider/host verified | Not applicable to the pure aggregation fixture | The test invokes local pure report builders and does not exercise a CMS host or provider.                                                         |
| Merged                 | Not merged                                     | This evidence and test are in local candidate commits on `codex/m13-stock-report-tiebreak-20270101`.                                              |
| Released               | Not established                                | No package publication or released-artifact verification is claimed.                                                                              |

## Limitations

- This scenario does not verify date-filter edge cases, every report family, dashboard presentation, authorization, refunds, multiple currencies, host order discovery, or provider behavior.
- A local shared fixture does not establish WooCommerce runtime equivalence, independent-host behavior, released artifacts, or overall M13 completion.
