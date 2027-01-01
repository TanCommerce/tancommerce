# M13 analytics import exclusion source assessment

## WooCommerce 11.4.1 reference

The 11.4.1 [`Orders Stats DataStore`](https://github.com/woocommerce/woocommerce/blob/1a45846da638c3de37a684554d5331a704df73e1/plugins/woocommerce/src/Admin/API/Reports/Orders/Stats/DataStore.php) adds a defense-in-depth check in `update()`. It re-evaluates `OrdersScheduler::is_excluded_from_import()` before writing analytics stats. An excluded record is skipped. If the check returns an unknown result, the stats update fails without writing. The scheduler applies the same import conditions and clears or retains failed-import state according to the result. The import-condition filter can cover an order and a refund's parent order.

This is inherited REP-02 analytics behavior and an M16 migration/reporting boundary. It does not introduce a second report family. The code change was found while comparing WooCommerce 11.3.2 and 11.4.1 tagged `Orders/Stats/DataStore.php` on 2027-01-01. The changed lines are runtime behavior, beyond the docblock-only edits elsewhere in the Analytics report sources reviewed for this increment.

## TanCommerce boundary and acceptance needed

TanCommerce reports read saved orders through the host-provided `listAuthorizedOrders` callback instead of importing records into WooCommerce Analytics tables. The callback can omit records under host policy, but the current parity evidence does not define a cross-report import-exclusion policy or a distinct failure outcome when the host cannot decide whether a historical imported order should count.

| Scenario                                                                         | Required outcome before the core row can close                                                                                      |
| -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| A migration or host integration marks an imported order excluded from analytics. | Product, order, coupon, tax, shipping, customer and category reports consistently omit the order and any associated refund records. |
| The host cannot determine whether an imported order is excluded.                 | The report fails or marks the result incomplete under an explicit shared policy. It does not silently count an ambiguous record.    |
| An imported refund belongs to an excluded parent order.                          | The refund follows the parent exclusion policy and does not appear independently in refund-sensitive totals.                        |
| A previously counted order changes to excluded or becomes eligible again.        | The host can refresh report visibility without duplicating or partially retaining derived report rows.                              |

Ownership remains unresolved between the host's migration/import adapter and shared `tancommerce` report contracts. The WordPress-specific `woocommerce_analytics_orders_import_where_clauses` filter and analytics tables do not belong in TanCommerce core. A proposed equivalent needs an explicit host contract and independent review before implementation is claimed.

## Evidence state

| Stage                  | State                             | Evidence                                                                                                                                              |
| ---------------------- | --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Specified              | Partial                           | WooCommerce 11.4.1 source behavior and required TanCommerce outcomes are recorded above. Exact TanCommerce owner and failure policy remain undecided. |
| Implemented            | Not established                   | TanCommerce report builders accept the orders supplied by the host but do not expose a shared import-exclusion policy.                                |
| Locally verified       | Not established                   | No cross-report exclusion fixture or ambiguity/failure test exists yet.                                                                               |
| Provider/host verified | Not established                   | No representative host migration/import adapter was exercised.                                                                                        |
| Merged                 | Not applicable to this assessment | This is a local source and parity-gap assessment.                                                                                                     |
| Released               | Not established                   | No release behavior is claimed.                                                                                                                       |

This gap prevents closing the full REP-02 report-inclusion behavior until the host boundary and acceptance policy are reviewed and verified.
