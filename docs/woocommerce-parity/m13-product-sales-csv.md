# M13 product sales CSV evidence

## Reference and boundary

The approved WooCommerce core baseline is 11.4.1, tag commit
`1a45846da638c3de37a684554d5331a704df73e1`. WooCommerce released 11.4.1 as stable on 2026-12-17. The official
[Analytics guide](https://woocommerce.com/document/woocommerce-analytics/) and
[Products Report guide](https://woocommerce.com/document/woocommerce-analytics/products-report/)
were checked on 2027-01-01. The Analytics guide says report tables can download their data as CSV;
the Products Report guide describes product rows and their supported report dimensions. This slice
adds the missing product-totals export path to TanCommerce's existing variant CSV operation.

The operation already authorizes staff, discovers only host-authorized orders, records completeness
metadata, escapes CSV cells, excludes order/customer/provider identifiers, and caps synchronous
exports at 5,000 matching rows. This increment reuses those safeguards for product rows.

## Ownership and dependencies

- `tancommerce` owns the authorized export operation, full filtered row collection, product-row CSV
  serialization, formula neutralization, and the existing explicit row cap.
- The starter owns the Download control and sends the selected product/variant grouping with the
  current date, product, search, category, and sort filters.
- The host supplies staff authorization and tenant-scoped authorized order discovery through the
  existing core contract. TanStack CMS supplies operation dispatch and the authenticated request
  context.
- Product and variant exports use the existing `tancommerceGetProductSalesReport` calculations and
  filters. Exporting reads all matching rows, independent of the table's current page.
- No provider API is called. No new storage field or upstream TanStack CMS change is required.

Product rows do not have one canonical SKU in TanCommerce because SKU is stored on variants. This
slice exports the product ID/title, currency, sold-variation count, units, net sales, and order count;
it does not invent a product SKU or combine a variable product's variant SKUs.

## Acceptance scenarios

| Scenario                                                                                       | Expected result                                                                                                                                          |
| ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Staff exports the product totals view                                                          | The response contains one row per filtered product and currency with product ID, current title, sold-variation count, units sold, net sales, and orders. |
| Staff exports a product view on page 3 with active search, category, and exact-product filters | The CSV contains all matching rows across report pages, retains the report scope metadata, and does not export only the visible page.                    |
| Staff selects a different product sort or sort direction before export                         | CSV rows use that sort order and the same direction as the displayed product report.                                                                     |
| Staff exports variant details                                                                  | Existing variant CSV columns and row contents remain unchanged.                                                                                          |
| Staff requests product grouping with variant-only SKU sorting                                  | The core input is rejected before order discovery; an unsupported sort is not silently applied to a product row.                                         |
| A matching export exceeds 5,000 rows                                                           | The operation returns `limit_exceeded` with the row count and cap and does not construct or return an oversized CSV.                                     |
| Product names, IDs, or other CSV cells begin with spreadsheet formula characters               | CSV serialization neutralizes the cell so spreadsheet software does not execute it as a formula.                                                         |
| Export rows contain order, shopper, or payment-provider identifiers                            | No such identifiers appear in product or variant CSV output.                                                                                             |
| Staff lacks export permission or tenant order discovery fails                                  | The operation denies or fails without returning partial CSV data or discovering unauthorized orders.                                                     |
| Product report rows are incomplete due to missing sales or refund allocations                  | The CSV metadata records the same incomplete state and missing counts as the report response.                                                            |

## Evidence state

| Stage                  | State                       | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ---------------------- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Specified              | Complete for this increment | Reference baseline and date, package boundaries, row contract, failure cases, dependencies, and limitations are recorded above.                                                                                                                                                                                                                                                                                                                                                                                           |
| Implemented            | Complete and merged         | Core serializes product-group rows; the authorized operation selects product or variant mode; the starter exposes the export button in both report views and sends active filters without the current page offset.                                                                                                                                                                                                                                                                                                        |
| Locally verified       | Passed focused tests        | `product-sales-csv.test.ts` passed 8/8; four targeted `order-administration.test.ts` cases passed, including authorization, grouping/sort rejection, no-PII output, and 26 rows across the default 25-row table boundary; starter report tests passed 19/19.                                                                                                                                                                                                                                                              |
| Workspace checks       | Passed                      | `vp run ready` passed: core 144 files / 1,056 tests (24 skipped), create 5 / 14, starter 81 / 333 (1 skipped), Paystack 11 / 60, Flutterwave 11 / 56; min-max has no test files. `vp check` passed (916 formatted files; no warnings, lint errors, or type errors in 592 files). `node scripts/check-package-quality.mjs` passed publint for all five packages and checked 17 declaration files. `node scripts/verify-links.mjs` found no broken relative links across 66 Markdown files. Core and starter builds passed. |
| Hosted CI              | Passed for PR #292          | [PR #292](https://github.com/TanCommerce/tancommerce/pull/292) passed both core test shards, PostgreSQL quantity/concurrency, workspace verification, ready, docs, changeset, [spec analysis](https://github.com/TanCommerce/tancommerce/actions/runs/51232975820), [CodeQL](https://github.com/TanCommerce/tancommerce/runs/158251296542), and [zizmor](https://github.com/TanCommerce/tancommerce/actions/runs/51232975868).                                                                                            |
| Provider/host verified | Not applicable to providers | No payment provider is involved. Representative external host behavior is not claimed until a host-level run exists.                                                                                                                                                                                                                                                                                                                                                                                                      |
| Merged                 | Merged to `origin/main`     | [PR #292](https://github.com/TanCommerce/tancommerce/pull/292) was squash-merged on 2026-12-23 as `2dd4ec35b201f673a2c53c341f784548d53338e7`. Post-merge [CI](https://github.com/TanCommerce/tancommerce/actions/runs/51234494705), [CodeQL](https://github.com/TanCommerce/tancommerce/actions/runs/51234494791), and [GitHub Actions security](https://github.com/TanCommerce/tancommerce/actions/runs/51234494761) all passed on the merge commit.                                                                     |
| Released               | Not established             | No package publication or released artifact is claimed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

## Known limitations and parity exclusions

- This earlier synchronous CSV slice has a 5,000-row cap. Background delivery for product sales is
  specified separately in [M13 product sales background export evidence](./m13-product-sales-background-export.md).
  That work is implemented and merged in [PR #294](https://github.com/TanCommerce/tancommerce/pull/294);
  its hosted checks passed. It still requires host session resolution, a scheduler and mail adapter,
  and exports above the row cap remain unsupported.
- Product rows cannot include a singular product SKU while the catalog contract stores SKU values on
  variants. Product/variant SKU parity remains open.
- Product-group rows now include the current stock state, derived status, and quantity from the
  product sales report. Their explicit active-variant aggregation and variable-product limitation
  are recorded in [M13 product sales product stock evidence](./m13-product-sales-product-stock-aggregation.md).
- The export does not claim parity for every visible WooCommerce Products table field, configurable
  column visibility, report date type, refund-date attribution, or custom excluded order statuses.
- This increment does not close REP-02, M13, the M08 core-parity gate, or WooCommerce core parity.
