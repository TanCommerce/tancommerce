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

Product rows are currently emitted only when all saved line IDs, quantities, and
unit amounts exist, line totals reconcile exactly to the saved order subtotal,
and the order has no order-level discount, coupon, tax, shipping, fee, or
in-range refund that lacks a product allocation. The current implementation's
`grossSales` is the saved product line subtotal and its `totalSales` matches only
in this no-adjustment subset. It does not yet produce WooCommerce's discounted
product net revenue, product tax, quantity-proportional shipping, shipping tax,
or product-level refund rows. Product names are not stored on the line snapshot,
so the starter currently labels rows with the saved product ID. Unsupported
cases return a conflict instead of displaying totals that could be
misattributed.

This is an intentional evidence boundary. It gives a usable product segment for
a fully allocated subset while preserving an explicit unsupported outcome for
common orders whose saved snapshots do not provide WooCommerce-equivalent line
allocations. It does not satisfy full product segment parity.

## Acceptance evidence

| Scenario                                                                                     | Expected result                                                                           | Local evidence                                                         |
| -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| One order has two saved product IDs with quantities and line amounts reconciling to subtotal | Each product has one segment row with order count, item count, and line gross             | `packages/core/tests/revenue-report.test.ts`                           |
| Product segment is shown for a supported range                                               | The starter labels the segment Product and its period table follows the selected interval | `packages/starter/src/routes/admin.revenue-report.tsx` and route tests |
| An order has a discount or coupon without product allocation                                 | The core operation fails closed with a conflict                                           | `packages/core/tests/revenue-report.test.ts`                           |
| A historical order line lacks product ID or line amount                                      | The core operation fails closed and does not consult current catalog data                 | Core Revenue validation                                                |
| An in-range refund lacks product allocation                                                  | The core operation fails closed                                                           | Core Revenue validation                                                |

## Evidence state

| Stage                     | State                                                       | Evidence                                                                                        |
| ------------------------- | ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Specified                 | Bounded subset and explicit unsupported conditions recorded | This document and pinned WooCommerce sources above                                              |
| Implemented               | Candidate code on parity worktree                           | Core builder, authorized operation input, starter selector, and CSV segment rows                |
| Locally verified          | Focused tests pass after final verification                 | Product segment, unsupported discount case, existing coupon segment, and baseline Revenue tests |
| Provider or host verified | Not established                                             | Representative host authorization and saved-order scenarios remain required                     |
| Merged                    | Not merged                                                  | This work remains on the parity branch until an appropriate batched merge                       |
| Released                  | Not established                                             | No package publication or released-consumer proof                                               |

## Remaining gaps

Full WooCommerce product segmentation still needs saved product allocations for
discounted line totals, line taxes, quantity-proportional shipping and shipping
tax, and refund components. TanCommerce must preserve integer minor units and
define remainder behavior where WooCommerce stores a fractional per-item
shipping allocation. Product labels need authorized catalog presentation
metadata with deletion and renaming semantics that preserve historical
identity. Verify the complete WooCommerce 11.4.2 product-segment response and
behavior against executable fixtures, including multiple products, repeated
coupons, partial and full refunds, tax and shipping, empty periods, and
currencies. Until these cases and representative-host checks pass, this
increment cannot support an M13 or WooCommerce core parity claim.
