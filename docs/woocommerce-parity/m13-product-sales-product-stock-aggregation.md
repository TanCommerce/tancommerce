# M13 product sales product stock columns

## Reference and boundary

The comparison baseline is WooCommerce core 11.4.1, tag commit
`1a45846da638c3de37a684554d5331a704df73e1`. WooCommerce released 11.4.1 as stable on 2026-12-17. The official
[Products Report guide](https://woocommerce.com/document/woocommerce-analytics/products-report/)
was checked on 2027-01-01. It lists product status and stock quantity among Products Report
columns. The tagged
[Products Report controller](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/src/Admin/API/Reports/Products/Controller.php)
and [Products Stats controller](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/src/Admin/API/Reports/Products/Stats/Controller.php)
remain the version-specific report references.

This increment adds current stock information to the existing product-group sales table and its
CSV export. It does not change historical sales calculations, variant details, or the M13 claim
gate. WooCommerce's public guide names the columns but does not define how a variable product's
quantity is aggregated from its children. TanCommerce therefore exposes its own explicit current
variant rollup and retains that difference as a parity limitation pending an executable WooCommerce
11.4.1 comparison.

## Ownership and dependencies

- `tancommerce` reads current active variant inventory through the TanStack CMS storage query
  contract, derives the product-level stock view, and includes it in product-group report and CSV
  rows. It does not add CMS collection fields or trust client-supplied inventory.
- The starter uses the existing TanStack CMS `AdminDataTable` and displays the core result. It
  explains the current-inventory and aggregation rules next to the table.
- TanStack CMS supplies staff session and collection access checks, authenticated operation
  dispatch, and the storage query adapter. No upstream change is required.
- Product title, category and sales data continue to use the existing REP-02 path. Variant mode
  keeps its per-variant stock columns. Product-group CSV keeps its existing authorization and
  spreadsheet-formula protection.

## Defined TanCommerce rollup

- Read every non-deleted variant linked to a product represented in the product report. Only
  variants whose `isActive` field is not `false` contribute. Variants without a sales row are still
  included. Inventory is read as current catalog state, independently of report dates or currency.
- If all active variants track inventory, `stockState` is `tracked` and `stockQuantity` is their
  safe-integer sum. If none track inventory, state is `untracked` and quantity is null. If tracking
  is mixed, state is `mixed` and quantity is null. No active variants, malformed inventory, unsafe
  totals, or an incomplete storage read produce `unavailable` and null values.
- Product status is `in_stock` if any active variant is in stock; otherwise it is `on_backorder` if
  any active variant is on backorder; otherwise it is `out_of_stock` when all active variants are
  out of stock. If none of those rules determines a status, status is unavailable.
- The same product stock observation appears on each currency row for a product. It is not added to
  currency totals or combined across different products.

## Acceptance scenarios

| Scenario                                                                                                                                     | Expected result                                                                                                                         |
| -------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| A variable product has two active tracked variants with current quantities 4 and 6, only one of which sold during the selected report period | Product mode includes both active variants and reports tracked stock quantity 10.                                                       |
| The same product has an inactive tracked variant with quantity 90                                                                            | The inactive variant does not change the product stock quantity.                                                                        |
| A product has active variants with mixed tracked and untracked inventory, with at least one in-stock variant                                 | The row reports mixed tracking, no combined quantity, and in stock status.                                                              |
| All active variants are untracked and one is on backorder while none are in stock                                                            | Quantity is not tracked and the product status is on backorder.                                                                         |
| A product has no current active variants or a current variant has malformed stock data                                                       | The product row shows unavailable stock and does not infer a quantity or status.                                                        |
| The stock query fails, changes during pagination, or returns duplicate rows                                                                  | The report fails with a controlled unavailable outcome and returns no partial product totals.                                           |
| A staff user cannot read product or variant collections                                                                                      | The CMS access check denies the report before stock data is returned.                                                                   |
| Staff exports product-group CSV                                                                                                              | CSV rows carry the same current stock state, status and quantity as the product report, with no order, shopper or provider identifiers. |
| Staff opens a date range with no new sales but current stock has changed since the orders                                                    | Product sales remain date-scoped while the stock columns show current variant inventory.                                                |

## Evidence state

| Stage                  | State                                                              | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ---------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Specified              | Complete for this increment                                        | WooCommerce 11.4.1 baseline, official Products Report guide, storage/UI ownership, rollup semantics, acceptance and failure scenarios are recorded above.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Implemented            | Complete and merged                                                | Core queries all active child variants and adds the rollup to product rows and product-group CSV; the starter displays both stock columns with the aggregation rule.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Locally verified       | Focused suites and changed-file checks passed                      | Core order-administration, product-sales CSV, and starter screen suites passed 97/97 tests; the starter screen rerun after the final table change passed 14/14. Changed-file `vp check` passed formatting, lint, and type checks. The local full-workspace `vp check` at that time hit a `vite/client` type-resolution error from the installed Nitro declaration; this is recorded as a local environment limitation, not a successful local full-suite check.                                                                                                                                                                                                                |
| Hosted CI              | Passed on PR #296                                                  | Final head `751b77fef84dc01471971989fbe52b3d80343279` passed both core shards, PostgreSQL quantity-rule concurrency, workspace verification, docs, Changesets, readiness, CodeQL analysis, CodeQL, and Actions security. See [PR #296](https://github.com/TanCommerce/tancommerce/pull/296), [CI 51255129980](https://github.com/TanCommerce/tancommerce/actions/runs/51255129980), [analysis 51255129970](https://github.com/TanCommerce/tancommerce/actions/runs/51255129970), [CodeQL 158324182004](https://github.com/TanCommerce/tancommerce/runs/158324182004), and [Actions security 51255130064](https://github.com/TanCommerce/tancommerce/actions/runs/51255130064). |
| Provider/host verified | Not applicable to payment providers; external host not established | This read-only report makes no payment-provider calls. Representative external host storage and auth have not been exercised.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Merged                 | Merged to `origin/main`                                            | PR [#296](https://github.com/TanCommerce/tancommerce/pull/296) merged on 2026-12-23 at 05:30:08 UTC as `61011e64cf9e43114e5f60d9f7e9e2c1b26aa38d`. Post-merge CI [51256760705](https://github.com/TanCommerce/tancommerce/actions/runs/51256760705), CodeQL [51256760692](https://github.com/TanCommerce/tancommerce/actions/runs/51256760692), and Actions security [51256760622](https://github.com/TanCommerce/tancommerce/actions/runs/51256760622) passed.                                                                                                                                                                                                                |
| Released               | Not established                                                    | No package publication or release artifact has been verified.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |

## Known limitations and parity exclusions

- The variable-product rollup is explicit TanCommerce behavior. WooCommerce's guide lists stock
  columns but does not specify equivalent aggregation, and no executable WooCommerce 11.4.1
  instance has been compared. This increment does not establish variable-product stock parity.
- Quantity is unavailable when variant tracking is mixed; stock is current rather than historical.
- Product-level SKU, product-mode SKU sorting, WooCommerce's full Single Product analytics view,
  configurable report columns, and all other limitations in
  [the product sales report evidence](./m13-product-sales-report.md) remain open.
- M13, REP-02, M08 and overall WooCommerce core parity remain incomplete.
