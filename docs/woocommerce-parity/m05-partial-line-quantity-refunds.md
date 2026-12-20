# M05 partial line quantity refunds

## Comparison and boundary

This increment adds quantity-selected product line refunds to the existing M05 single-store Stripe
and manual-offline refund paths. It compares with WooCommerce 11.3.2's tagged REST refund
`DataUtils` quantity calculation and inclusive tax split, plus the
[WooCommerce refund guide](https://woocommerce.com/document/woocommerce-refunds/). The guide
allows decimal quantities in its admin tax helper, while this increment accepts positive integer
quantities only. TanCommerce derives all amounts from the saved checkout snapshot; the browser's
quantity and displayed estimate are inputs for selection only.

Comparison source: WooCommerce 11.3.2 tag, checked 2026-12-20. Executable source references are
[`DataUtils.php`](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/src/Internal/RestApi/Routes/V4/Refunds/DataUtils.php)
and [`NumberUtil.php`](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/src/Utilities/NumberUtil.php).
The reference harness is `scripts/reference/woocommerce-11.3.2-refund-quantity.sh`.

## Implemented contract

- A staff selection may include `variantId` and a positive integer `quantity`. Omitted quantity
  retains the prior behavior and means all remaining refundable units.
- The server looks up the original item quantity, gross amount, saved tax buckets, and active refund
  ledger. It rejects quantities over the remaining units and ignores/rejects client monetary fields.
- Each request derives the line gross from saved gross / original quantity and rounds to currency
  minor units using half-up rounding. Amount cannot exceed the saved remaining gross.
- For each stored tax bucket, the server allocates tax in proportion to the saved gross amount,
  rounds to minor units, and rejects any tax allocation above that bucket's remaining refundable
  balance. It does not recompute tax using current rate settings.
- If a request consumes all remaining units, it closes to the remaining gross only when every
  active earlier item allocation matches its own quantity-derived gross. An earlier amount-only or
  off-schedule allocation cannot silently release its withheld remainder.
- The starter allows staff to select fewer remaining units, previews the amount from order detail,
  and sends only the item ID and quantity. The core operation recomputes amount and tax from stored
  order data. Restocking remains gated on the existing Stripe confirmation or manual recording
  outcome and restores no more than the selected checkout-reduced quantity.

## Acceptance scenarios

1. An order item has saved gross 2,000 minor units, saved tax 182, and quantity two. Selecting one
   unit produces a 1,000 minor-unit gross refund with 91 tax; selecting both produces the exact
   remaining gross and tax.
2. A 3,105 minor-unit discounted line has saved tax buckets 270 and 135 over three units. Selecting
   one unit produces gross 1,035, tax buckets 90 and 45, and total tax 135, matching the stored
   order proportions.
3. A 100 minor-unit untaxed line with three units refunded one at a time produces 33, 33, then 34
   minor units. The final unit closes only the remaining rounding residue.
4. Quantity zero, a non-integer, an unsafe integer, or a quantity above the remaining quantity is
   rejected. A refund is not recorded and inventory does not change.
5. Client-supplied item amount, tax, or alternate line fields cannot change the server-derived
   refund. Missing, inconsistent, or malformed saved order inputs fail closed.
6. A previous amount-only refund blocks item allocation. A prior off-schedule item amount cannot
   be topped up through the final quantity selection.
7. A confirmed Stripe refund restocks only the selected amount of checkout-reduced inventory once;
   pending, unknown, or failed Stripe outcomes do not restock. A manual refund records only the
   already completed external action and keeps the same inventory retry protections.
8. The starter keeps an edited quantity field clearable while staff replace its contents, rejects
   an empty/out-of-range selection on submit, and sends the integer quantity without price or tax.

## Evidence state

| Stage                  | State                                       | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ---------------------- | ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Specified              | Defined for this bounded increment          | This comparison and acceptance scenarios                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Implemented            | In this worktree; awaiting review and merge | Core saved-order allocation, starter selection, and itemized refund tests                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Locally verified       | Focused tests and workspace checks passed   | Current focused refund suites: 49 core tests and 11 starter Orders screen tests. The full core suite passed 900 tests with 24 skipped before the final history guard; the full starter suite passed 218 with 1 skipped before the final inline validation guard. Build, workspace `vp check`, hygiene, publint, and declaration scan pass. The combined recursive test run hit one 5-second checkout-screen timeout under load; that test passed alone and the full starter suite passed serially. |
| Woo reference checked  | Passed on 2026-12-20                        | `scripts/reference/woocommerce-11.3.2-refund-quantity.sh` executed the tagged PHP methods: quantity sequence 33/33/34 and discounted multi-rate gross/tax 1035/(90,45) minor units                                                                                                                                                                                                                                                                                                                 |
| Provider/host verified | Not established                             | No representative host authorization or merchant Stripe account was exercised                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Released               | Not established                             | No package publication or clean-install evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

## Remaining limitations

This slice does not complete WooCommerce refund parity. It does not support fractional returned
quantities, arbitrary amount allocation within an item, refunds to shipping or fees through a custom
amount editor, asynchronous reconciliation, disputes, customer refund communications, or Stripe
Connect/marketplace refunds. Provider and host behavior remain distinct verification gates.
