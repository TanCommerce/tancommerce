# M13 Revenue product identity prerequisite

## Reference and boundary

WooCommerce 11.4.2 Revenue product segments group product-level order-stat rows by
`wc_order_product_lookup.product_id`. The tagged
[Orders Stats data store](https://github.com/woocommerce/woocommerce/blob/11.4.2/plugins/woocommerce/src/Admin/API/Reports/Orders/Stats/DataStore.php)
selects that product identity with each saved order line. The Revenue
[segmenter](https://github.com/woocommerce/woocommerce/blob/11.4.2/plugins/woocommerce/src/Admin/API/Reports/Orders/Stats/Segmenter.php)
uses the order-product lookup table for product-related segments.

TanCommerce checkout and historical-order imports already write the product ID
with an order line when it is known. The staff order reader previously discarded
that optional field while validating the order. This increment preserves the
saved product ID in authorized order details and carries a typed optional field
through the Revenue order input. It does not implement Revenue product
segmentation or resolve missing identity from the current catalog.

## Acceptance evidence

| Scenario                                        | Expected result                                                                                               | Local evidence                                     |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| An authorized order line has a saved product ID | The staff order detail retains the product ID with its variant and quantity                                   | `packages/core/tests/order-administration.test.ts` |
| A legacy order line has no product ID           | Existing order reads continue to succeed and omit the optional field                                          | Existing order-administration tests                |
| Revenue receives saved order lines              | The report input type permits optional product and variant identity without changing current aggregate totals | `packages/core/tests/revenue-report.test.ts`       |

## Evidence state

| Stage                     | State                                           | Evidence                                                                                                                                                                                                                                                                                   |
| ------------------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Specified                 | Bounded prerequisite specified                  | This document and the WooCommerce 11.4.2 source links above                                                                                                                                                                                                                                |
| Implemented               | Candidate implementation present                | The order line reader preserves optional `productId`; the Revenue order item type carries optional line identity                                                                                                                                                                           |
| Locally verified          | Focused tests passed                            | The focused order-administration and Revenue suites passed 126 tests. They cover saved identity retention and unchanged aggregation. Core and starter builds, declaration scanning, package publishability, lint/type/format checks, evidence-index validation, and docs links also passed |
| Provider or host verified | Not applicable to the local identity projection | Representative-host authorization remains part of the overall M13 gate                                                                                                                                                                                                                     |
| Merged                    | Not merged                                      | The change is on the existing main-based parity worktree branch                                                                                                                                                                                                                            |
| Released                  | Not established                                 | No publication or released-consumer verification is claimed                                                                                                                                                                                                                                |

## Remaining gaps

Revenue `segmentby=product`, category, variation, and customer-type behavior is
still absent. Full product segment accounting needs pinned comparison fixtures
for line-level sales, coupons, tax, shipping, and refunds. A missing historical
product ID must have an explicit unsupported outcome. Current catalog relations
must not silently rewrite historical identity. This prerequisite does not close
REP-02, M13, or the M08 core-parity gate.
