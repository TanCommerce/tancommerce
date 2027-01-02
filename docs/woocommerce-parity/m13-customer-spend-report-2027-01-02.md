# M13 bounded customer spend report

## Reference and explicit boundary

This increment compares the customer report with WooCommerce 11.4.2 at tag
commit [`be97282db145812d98dc439275117fd295b496bc`](https://github.com/woocommerce/woocommerce/tree/be97282db145812d98dc439275117fd295b496bc).
The current official [Customers report guide](https://woocommerce.com/document/woocommerce-analytics/customers-report/)
describes registered-customer and guest records, identity and location fields,
order and spend measures, filters, sorting, individual views, CSV export, and
background export for larger result sets. The 11.4.2 controller and data store
are linked from the [source-row inventory](./woo-11-4-2-source-row-map.json).

TanCommerce does not currently persist an order-to-customer relation that
supports the full WooCommerce customer record model. This increment therefore
uses the normalized email saved on each order as a report-local grouping key.
It trims surrounding whitespace and folds case. The report groups records only
when email and currency both match. It does not create a canonical profile,
claim that an address identifies one person, or join a guest to a CMS account.
That ownership and retention decision remains open.

The core operation owns staff-authorized report aggregation. The starter renders
the result in TanStack CMS's native admin shell and table. TanStack CMS continues
to own staff authentication and permissions. No new package or upstream CMS
change is required for this bounded increment.

## Implemented behavior

- `tancommerceGetCustomersReport` reads only host-discovered orders that pass
  transaction-level host authorization. Repeated order IDs, malformed discovery
  pages, out-of-range records, or unavailable storage fail closed.
- Report rows include only eligible `on-hold`, `processing`, and `fulfilled`
  orders with a valid saved email. Cancelled, pending, refunded, failed, and
  paid-but-not-fulfilled orders are excluded by status.
- Rows are grouped by normalized order email and currency. Net spend is the
  stored order amount less the recorded refund amount. Order count, average
  order value, first order date, and last order date use the inclusive
  store-local date range.
- Staff can search by email substring, sort by email, order count, spend, or
  first/last order date, and request cursor pages of up to 100 rows. Sorting
  uses deterministic email/currency tie-breaks. Spend sorting groups currencies
  separately and compares minor-unit amounts only within a currency.
- Mixed currencies remain separate. No conversion occurs. Malformed money,
  refunds greater than the order amount, or unsafe aggregate values fail closed.
- The starter exposes the report to authorized human staff in a route using the
  native `AdminShell` and `AdminDataTable`. API-key, agent, and collection-scoped
  sessions do not receive customer rows. Response headers remain private.

## Acceptance evidence

| Scenario                                                                                 | Expected result                                                                                | Evidence                                                                                                       |
| ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Account and guest orders use the same trimmed, case-folded email and currency            | One report row combines their counts and spend                                                 | `packages/core/tests/customer-analytics-report.test.ts` and `packages/core/tests/order-administration.test.ts` |
| A partially refunded eligible order is included                                          | Spend is reduced by the recorded refund                                                        | Same core tests                                                                                                |
| A customer has orders in multiple currencies                                             | Separate currency rows are returned without FX                                                 | Same core tests                                                                                                |
| Missing or invalid order email                                                           | The order is not represented as an identified customer row                                     | Same core tests                                                                                                |
| An order is outside the selected store-local range or has an excluded status             | It is not included                                                                             | Same core tests                                                                                                |
| Staff searches, sorts, and walks result pages                                            | Search is normalized, sorting is stable, and bounded pages continue by cursor                  | `packages/core/tests/customer-analytics-report.test.ts`                                                        |
| Discovery repeats an order, returns a malformed page, or host authorization denies a row | The operation fails closed or omits the unauthorized row without exposing it                   | Order administration integration tests                                                                         |
| A human staff session opens the starter report                                           | Customer rows, order count, spend, average value, and dates render through the CMS admin shell | `packages/starter/tests/admin-customers-report-screen.test.tsx`                                                |
| An API-key session opens the route                                                       | Customer rows and the admin shell are withheld                                                 | Same starter test                                                                                              |
| Refund exceeds order amount, currency is invalid, or aggregate exceeds safe bounds       | No partial customer total is returned                                                          | `packages/core/tests/customer-analytics-report.test.ts`                                                        |

## Evidence state

| Stage                  | State                            | Evidence                                                                                                                                                                                                                                                                                                                                                                       |
| ---------------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Specified              | Bounded behavior specified       | This document, WooCommerce 11.4.2 source reference, explicit email grouping and spend policies, failure cases, and remaining gaps                                                                                                                                                                                                                                              |
| Implemented            | Candidate implementation present | Core operation and aggregation, starter route/navigation, client-operation type coverage, and changeset are in the candidate branch                                                                                                                                                                                                                                            |
| Locally verified       | Focused tests and builds passed  | Core and starter builds passed. `vp check`, aggregation, filtering/pagination, staff authorization and discovery-failure tests passed, along with both starter screen tests. The full order-administration suite passed 98 tests. Hygiene, package lint, declaration, and evidence-index checks passed. Full workspace tests and host/released-artifact checks remain pending. |
| Provider/host verified | Not established                  | No independent representative host or deployed tenant test was run. Payment-provider verification is not applicable to this read-only report.                                                                                                                                                                                                                                  |
| Merged                 | Not merged                       | This is a local main-based candidate.                                                                                                                                                                                                                                                                                                                                          |
| Released               | Not established                  | No package publication or released-consumer verification was performed.                                                                                                                                                                                                                                                                                                        |

## Gaps that remain open

This does not establish full WooCommerce Customers report parity. TanCommerce
does not yet provide canonical registered-account identity, user name or role,
location, registration or last-active date, guest-account linking, multi-field
filters, single-customer views, selected-field CSV, asynchronous
exports, or released-artifact evidence. It excludes orders with missing or
invalid email from the customer rows while retaining them in other order
reports. A representative host must prove tenant-scoped discovery and
authorization before host behavior can be verified. The current definition of
net spend and eligible statuses is a TanCommerce contract and still needs a
version-pinned executable WooCommerce comparison before it can be called
behavioral parity.

This increment does not close REP-03, M13, M08, or any WooCommerce core parity
claim gate. The unresolved customer identity owner and privacy/retention policy
remain clarification items.
