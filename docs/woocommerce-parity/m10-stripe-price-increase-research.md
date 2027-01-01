# Stripe price increase notice comparison

## Reference and checked version

Checked 2027-01-01 against the official [Stripe Invoice object reference](https://docs.stripe.com/api/invoices/object?api-version=2024-10-28.acacia)
and the [Invoice Line Item reference](https://docs.stripe.com/api/invoice-line-item/object?api-version=2024-10-28.acacia).
The installed `stripe` package is 23.4.0. Its `InvoiceLineItem` type exposes
`amount`, `subtotal`, `currency`, `parent`, and `quantity`; it does not expose
`amount_excluding_tax`.

The invoice reference distinguishes `total` (after discounts and taxes) from
`total_excluding_tax` (after discounts without tax). Invoice-level totals can
include non-subscription items and credits, so comparing only `amount_due`,
`total`, or the unit price can produce a false price-increase claim. The line
reference provides subscription-item identity and line-level amount fields.

## Required comparison before customer wording

The reminder may say that the recurring price increased only when all of these
facts are provider-confirmed:

1. The upcoming preview belongs to the currently verified Stripe subscription,
   customer, account mode, and automatic-collection method.
2. The preview and most recent paid `subscription_cycle` invoice each have one
   complete, non-proration recurring line for the same Stripe subscription item.
3. Both lines use the same currency, and each line has an unambiguous amount
   after applicable line discounts and before tax. Invoice items, extra pages,
   missing fields, or inconsistent item identity suppress increase wording.
4. The upcoming amount is greater than the previous paid cycle amount. A plan
   interval, quantity, currency, or billing-cycle change without comparable
   recurring lines does not qualify for this wording.

When any evidence is missing or ambiguous, the existing reminder may still
state the provider-previewed upcoming payment amount but must not say that the
price increased. This comparison does not infer UK cooling-off eligibility or
legal compliance.

## Current implementation and remaining evidence

TanCommerce now compares a previous paid `subscription_cycle` invoice with the
upcoming preview when both contain exactly one complete, non-proration line for
the same subscription item, use the same currency, have no invoice-level
discounts, and contain no pretax credits. It calculates each recurring amount
from the line subtotal minus line discount amounts. A missing prior invoice,
wrong account mode/customer/subscription, extra line, additional page, item
mismatch, or invalid amount suppresses increase wording. The routine payment
amount still comes from Stripe's upcoming invoice preview.

Local fixtures verify an increase from a previous line amount of 10.00 to an
upcoming line amount of 15.00. A second local case uses the 7.50-to-15.00
discount transition observed in Stripe's sandbox and verifies that an
incomplete upcoming line page suppresses increase wording.

## Stripe sandbox observation

On 2027-01-01, an authenticated Stripe CLI sandbox was used to create a test
clock, a monthly USD 15.00 price, a two-month 50% coupon, a test customer and a
subscription with a Visa test payment method. The clock advanced from 2027-01-01
to 2027-02-15. Stripe returned the previous paid `subscription_cycle` line with
subtotal 1500 cents and a 750-cent line discount. It represented that same
discount in `pretax_credit_amounts` as type `discount`. The upcoming invoice
preview returned one matching, non-proration subscription-item line with
subtotal 1500 cents and no discounts; amount due was 1500 cents. No tax or
additional invoice items were present.

Sandbox record references: test clock `clock_1Ut5OOBvO5oIVpSjXIieVXU1`,
subscription `sub_1Ut5PNBvO5oIVpSjDFcEbI1t`, customer
`cus_VuvFBkt9YIIeYJ`, price `price_1Ut5OnBvO5oIVpSjy5XVh5LX`, and coupon
`FsYKqNji`. The clock is sandbox-only and Stripe returned its `deletes_after`
timestamp with the test clock record.

This confirms the provider's discount-expiry response shape and the local
calculation of 750 cents previously billed versus 1500 cents upcoming. It does
not verify the TanCommerce worker against a deployed host or released package.

More local failure cases are still required for tax changes, additional invoice
items, mismatched subscription items, non-discount pretax credits, and unchanged
or lower prices before the implementation can be treated as complete for this
extension behavior.
