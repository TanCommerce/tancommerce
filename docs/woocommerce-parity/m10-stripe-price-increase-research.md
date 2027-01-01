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

## Remaining implementation evidence

No increase comparison is implemented yet. A later implementation must inspect
the exact Stripe API response shape returned by the configured API version, use
current Stripe SDK types or validate a safely parsed Stripe response, and add
fixtures for discount expiry, tax changes, additional invoice items, incomplete
line pagination, mismatched subscription items, and unchanged or lower prices.
Provider sandbox evidence must confirm the discount-expiry transition before
this wording can be marked provider-verified.
