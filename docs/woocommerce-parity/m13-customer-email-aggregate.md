# M13 aggregate checkout-email count evidence

## Scope

The staff-only customer order report includes aggregate email coverage for eligible orders. It returns the number of distinct valid checkout email addresses in the selected store-local date range and per store-local date, plus the number of eligible orders with a valid address. It does not return email values or infer that an email address is a canonical person, customer record, or registered CMS account.

For aggregation, the operation trims surrounding whitespace and folds email case. A normalized address shared by account and guest orders counts once in the distinct-address total. Missing and invalid email values remain in the order and shopper-classification totals but do not count toward email coverage.

## Evidence

| Stage                  | State                      | Evidence                                                                                                                                                                                                                                                                                     |
| ---------------------- | -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Specified              | Bounded scenario specified | [`m13-customer-analytics-11-4-1.md`](./m13-customer-analytics-11-4-1.md) records the full REP-03 scope and remaining identity questions.                                                                                                                                                     |
| Implemented            | Partial                    | `buildCustomerOrdersReport` computes aggregate distinct-address and valid-email order counts. The authorized order reader passes the private email into the in-memory aggregation. Starter output renders only the counts.                                                                   |
| Locally verified       | Passed                     | Core report and authorized-operation tests, plus the starter screen test, passed on the candidate. Coverage includes trimming, case-folding, cross-account/guest deduplication overall and by date, invalid-email omission, staff-authorized order discovery, and no email values in output. |
| Provider/host verified | Not established            | Local CMS operation tests do not verify a representative independent host's access policy or order discovery.                                                                                                                                                                                |
| Merged                 | Not merged                 | This slice is on the local main-based parity worktree.                                                                                                                                                                                                                                       |
| Released               | Not established            | No released artifact or production behavior is claimed.                                                                                                                                                                                                                                      |

The full `vp run ready` run passed all eight tasks after the base aggregate was implemented. It reported 1,743 core tests passed and 24 skipped, 539 starter tests passed and one skipped, and no core type errors. The later per-date distinct-count follow-up passed the focused core and starter tests and `vp check`. Neither result establishes host or released-artifact behavior.

## Limitations

This is aggregate email-address coverage only. It does not create a canonical customer relation, merge customer profiles, expose identity fields, measure location or last activity, calculate per-customer spend or average order value, support the WooCommerce customer filter/view set, or export customer rows. The larger Customers Analytics gap remains open and blocks REP-03, M13, and the M08 claim gate.
