# M13 Revenue product segments

## Comparison target

This increment compares product segmentation with WooCommerce 11.4.2. The tagged
[Orders Stats data store](https://github.com/woocommerce/woocommerce/blob/11.4.2/plugins/woocommerce/src/Admin/API/Reports/Orders/Stats/DataStore.php)
reads saved order-product lookup rows. The tagged
[Revenue segmenter](https://github.com/woocommerce/woocommerce/blob/11.4.2/plugins/woocommerce/src/Admin/API/Reports/Orders/Stats/Segmenter.php)
aggregates product quantities, product gross revenue, coupons, refunds, taxes,
shipping, and net revenue by product identity. Coupon lookup joins repeat
order-level coupon facts for each product segment.

The tagged
[Products data store](https://github.com/woocommerce/woocommerce/blob/11.4.2/plugins/woocommerce/src/Admin/API/Reports/Products/DataStore.php)
sets product net revenue from each order line's discounted total and product
coupon amount from subtotal minus total. It stores line tax and divides order
shipping and shipping tax across line quantities. Product gross revenue is the
sum of product net revenue, product tax, allocated shipping, and allocated
shipping tax. The tagged
[OrderTraits](https://github.com/woocommerce/woocommerce/blob/11.4.2/plugins/woocommerce/src/Admin/Overrides/OrderTraits.php)
shows the shipping allocation rule. For ordinary sales it is total shipping
divided by total order quantity, multiplied by the line quantity. The
[Orders Stats data store](https://github.com/woocommerce/woocommerce/blob/11.4.2/plugins/woocommerce/src/Admin/API/Reports/Orders/Stats/DataStore.php)
also documents that order-level `gross_sales` is separate from the product
segment's `total_sales` field.

## Implemented scope

The core Revenue operation accepts `segmentBy: "product"`. It groups only by
`productId` stored on each authorized order line. It never resolves a missing
historical ID from the current catalog. The starter exposes a Product selector,
period rows, and the generic segment CSV output.

Product rows require saved line IDs, quantities, and unit amounts that reconcile
to the saved subtotal. Coupon discounts require complete saved line allocations.
Product tax requires valid saved per-line tax data when applicable. The
implementation derives quantity-proportional shipping and shipping tax from the
order totals. It retains fractional minor-unit shares through product grouping
and coupon-join repetition, then rounds the grouped amount once. An executable
WooCommerce 11.4.2 fixtures verify the one-cent shipping result for two lines
with the same product ID and two coupons, plus taxed item-and-shipping refunds for one and two product IDs
on their refund event dates. Saved item refunds map through historical variant
identity, and saved shipping refunds are split by refunded item quantity.
Taxed item and shipping refunds now have an executable WooCommerce comparison. Fee-only and shipping-only product segment rows remain unsupported
pending executable comparisons. Product names are not
stored on line snapshots, so the starter labels rows with saved product IDs.
WooCommerce product segments have no `gross_sales` column, so TanCommerce
returns `grossSales: null` for product rows. Unsupported cases return a conflict
instead of displaying totals that could be misattributed.

WooCommerce 11.4.2 joins coupon lookup rows before product-level aggregation.
Product lookup metrics repeat per coupon lookup row, and order coupon amounts
repeat per matching product lookup row. TanCommerce reproduces this
source-derived behavior. A local WooCommerce 11.4.2 fixture confirms the
observed product-row and coupon-amount repetition and the aggregated fractional
shipping result. The executable output and environment are recorded in
[`m13-revenue-product-runtime-2027-01-02.md`](./m13-revenue-product-runtime-2027-01-02.md).
The bounded taxed refund comparisons are recorded in
[`m13-revenue-product-refund-runtime-2027-01-02.md`](./m13-revenue-product-refund-runtime-2027-01-02.md) and
[`m13-revenue-multi-product-refund-runtime-2027-01-02.md`](./m13-revenue-multi-product-refund-runtime-2027-01-02.md).

## Acceptance evidence

| Scenario                                                                                     | Expected result                                                                                      | Local evidence                                                                            |
| -------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| One order has two saved product IDs with quantities and line amounts reconciling to subtotal | Each product has one segment row with order and item counts                                          | `packages/core/tests/revenue-report.test.ts`                                              |
| Saved coupon and product tax allocations reconcile                                           | Product net sales, taxes, quantity-shared shipping, and total sales use saved line facts             | `packages/core/tests/revenue-report.test.ts`                                              |
| Multiple coupon rows and product lookup rows share an order                                  | Product lookup values and joined coupon amounts follow the tagged source join behavior               | `packages/core/tests/revenue-report.test.ts`                                              |
| Two product lookup rows for one product share one cent of shipping and two coupon rows       | The repeated product segment reports two cents of shipping after grouped fractional allocation       | WooCommerce runtime fixture and `packages/core/tests/revenue-report.test.ts`              |
| Refunded items for two product IDs share one taxed shipping refund by refunded quantity      | The product segment carries negative item quantity and net, shipping, and total sales by refund date | WooCommerce multi-product refund fixture and `packages/core/tests/revenue-report.test.ts` |
| Product segment is shown for a supported range                                               | The starter labels the segment Product and its period table follows the selected interval            | `packages/starter/src/routes/admin.revenue-report.tsx` and route tests                    |
| An order has a discount or coupon without product allocation                                 | The core operation fails closed with a conflict                                                      | `packages/core/tests/revenue-report.test.ts`                                              |
| An order has tax without per-line product tax allocation                                     | The core operation fails closed with a conflict                                                      | Core Revenue validation                                                                   |
| A historical order line lacks product ID or line amount                                      | The core operation fails closed and does not consult current catalog data                            | Core Revenue validation                                                                   |
| An in-range refund lacks product allocation                                                  | The core operation fails closed                                                                      | Core Revenue validation                                                                   |

## Evidence state

| Stage                     | State                                                       | Evidence                                                                                                                                                                              |
| ------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Specified                 | Bounded subset and explicit unsupported conditions recorded | This document and pinned WooCommerce sources above                                                                                                                                    |
| Implemented               | Candidate code on parity worktree                           | Core builder, authorized operation input, starter selector, and CSV segment rows                                                                                                      |
| Locally verified          | Focused tests and bounded WooCommerce runtime fixtures pass | Product line discount, sale tax, fractional shipping, multiple-coupon join, taxed item and shipping refund date, missing-identity, unsupported-allocation, and baseline Revenue tests |
| Provider or host verified | Not established                                             | Representative host authorization and saved-order scenarios remain required                                                                                                           |
| Merged                    | Not merged                                                  | This work remains on the parity branch until an appropriate batched merge                                                                                                             |
| Released                  | Not established                                             | No package publication or released-consumer proof                                                                                                                                     |

## Remaining gaps

Full WooCommerce product segmentation still needs reference fixtures for
valid executable multiple-refund reference behavior, fee-only and shipping-only refunds, empty
periods, and currencies. TanCommerce's positive `returns` sign differs from
WooCommerce's negative product-segment `refunds` field. Product labels need
authorized catalog presentation metadata with deletion and renaming semantics
that preserve historical identity. Representative-host checks also remain
open. Until these cases pass, this increment cannot support an M13 or
WooCommerce core parity claim.
