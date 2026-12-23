# M13 product sales report pagination evidence

## Reference and boundary

The approved WooCommerce core baseline is 11.3.2, tag commit
`aada54f1a9169e352e1bb32be99a5949dbafe6d7`, approved on 2026-12-14. The official
[Analytics guide](https://woocommerce.com/document/woocommerce-analytics/) and
[Products Report guide](https://woocommerce.com/document/woocommerce-analytics/products-report/) were
checked on 2026-12-23. WooCommerce documents a 25-row default, selectable page size, previous and
next navigation, and direct page-number entry for Analytics tables.

TanCommerce already supports an offset cursor and a bounded `limit` on
`tancommerceGetProductSalesReport`. This slice connects that contract to the starter product report:
the default page size is 25, the page-size choices are 10, 25, 50, and 100, and staff can navigate
to any page in the current result set. Page-size choices are TanCommerce UI options; the WooCommerce
guide does not list a fixed set of choices.

The starter route owns the controls. `tancommerce` continues to own report filtering, sorting,
total-row count, and page slicing. Tenant order discovery and per-order authorization remain in the
existing host contract. TanStack CMS supplies `AdminShell`, route mounting, authentication, and
operation dispatch. No provider call, new storage field, or upstream TanStack CMS change is needed.

## Acceptance scenarios

| Scenario                                                                                                     | Expected result                                                                                                                                     |
| ------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Staff opens the product report without a page size or page number                                            | The report requests 25 rows, reports the current page and result count, and shows page 1 as current.                                                |
| Staff selects 50 rows per page and requests page 3 of a 253-row result                                       | The operation receives a 50-row limit and offset 100; the screen reports page 3 of 6 and rows 101 through 150.                                      |
| Staff selects a page directly while product, category, search, comparison, date, and sort filters are active | The requested page is shown and all active report filters remain in the URL and request.                                                            |
| Staff selects Previous page or Next page                                                                     | The adjacent page opens with the selected page size and the same active report filters.                                                             |
| Staff changes dates, grouping, search, category filters, or sorting                                          | The report starts at page 1 so the changed query does not inherit an obsolete offset.                                                               |
| Staff requests a page beyond the current result count                                                        | No report rows are shown for that page, the screen explains the available page range, and navigation offers the last valid page.                    |
| The page number is zero, negative, non-integral, above the accepted route bound, or page size is unsupported | Route validation rejects the query before product-report discovery runs.                                                                            |
| Staff lacks report authorization or the host cannot provide an authorized result                             | Existing operation checks deny or fail the report without exposing partial rows or changing the selected pagination state into trusted report data. |

## Evidence state

| Stage                  | State                               | Evidence                                                                                                                                                                                                                                                                                                           |
| ---------------------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Specified              | Complete for this increment         | WooCommerce 11.3.2 baseline, official documentation check date, package boundary, pagination contract, failure cases, and known gaps are recorded above.                                                                                                                                                           |
| Implemented            | Complete in this worktree           | The starter exposes the page-size selector, direct page entry, previous/next links, row-range status, out-of-range feedback, and filter-preserving page URLs. It sends the selected limit to core.                                                                                                                 |
| Locally verified       | Passed focused tests                | `product-sales-report-period-comparison.test.ts` and `admin-product-sales-report-screen.test.tsx` passed 19/19 after final edits, including selected page size/offset, invalid query values, page ranges, links, and filter preservation.                                                                          |
| Workspace checks       | Passed                              | `vp check` passed with no warnings, lint errors, or type errors; `vp run test:hygiene`, package quality, and `git diff --check` passed. `vp run ready` passed; its starter suite reported 332 passed and 1 skipped before the final invalid-query test was added, which is covered by the final focused 19/19 run. |
| Hosted CI              | Pending                             | No pull request has been opened for this increment.                                                                                                                                                                                                                                                                |
| Provider/host verified | Not applicable to payment providers | The report is read-only and does not call a payment provider. No representative external host has been exercised for this increment.                                                                                                                                                                               |
| Merged                 | Not merged                          | No pull request has been merged for this increment.                                                                                                                                                                                                                                                                |
| Released               | Not established                     | No package publication or released starter artifact is claimed.                                                                                                                                                                                                                                                    |

## Known limitations and parity exclusions

- Pagination is based on the existing synchronous report operation and offset cursor. This increment does not make a throughput, latency, or large-store capacity claim.
- The report still lacks product-mode SKU sorting because TanCommerce stores SKU values on variants and a parent-product row can cover several variants. Variant-mode SKU sorting remains available.
- Product-level CSV, configurable report date type, configurable excluded statuses, refund-date attribution, complete parent-product stock fields, and the full WooCommerce Products Report remain open gaps.
- This increment does not close REP-02, M13, the M08 core-parity gate, or WooCommerce core parity.
