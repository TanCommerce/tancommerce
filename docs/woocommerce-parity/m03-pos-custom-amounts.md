# POS custom amounts

The [WooCommerce mobile POS guide](https://woocommerce.com/document/woo-mobile-app-point-of-sale-mode/#adding-a-custom-amount)
describes one-off amounts, an optional name, a tax toggle and exclusion from
coupons. The guide identifies Android and iOS/iPad app version 26.2 availability
for the latter. The comparison target is WooCommerce 11.4.1, reviewed
2026-12-30. The mobile app behavior is a reference outcome, not a TanCommerce
device integration. The [11.4.1 cart totals source](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/includes/class-wc-cart-totals.php)
calculates fee tax separately from product tax and combines fee and shipping
tax for rounding. POS has no shipping charge.

A host opts in with `pointOfSale.resolveCustomAmounts`. The staff action
`custom_amount` must also be authorized for the location. A quote or cash sale
can include up to ten `customAmounts` with a positive amount in currency minor
units, an optional name and a taxable flag. The amount is before tax. The host
resolves the tax class, rates and policy revision. The starter exports
`createCmsPosCustomAmountResolver({ taxClass: "" })` to use published CMS
tax rates and the location destination. Hosts remain responsible for authorizing
the action and choosing the correct class.

The server includes each charge as a separate fee in the quote and order
pricing snapshot. Coupons apply to merchandise only. A custom-only sale is
supported without a coupon. Cash confirmation reprices and binds the policy
revision, charge details and cash to the reviewed quote and retry identity.
POS receipts include the fee amounts.

| Scenario                                                         | Local evidence                                                                   |
| ---------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Standalone and mixed charges                                     | CMS integration tests check fee totals, tax, cash change and persisted receipts. |
| Coupon with merchandise and charges                              | Only merchandise is discounted.                                                  |
| Changed tax policy or modified retry                             | Confirmation rejects stale or substituted input.                                 |
| Missing grant, disabled host, invalid amount or forged tax class | Requests fail before payment.                                                    |
| Destination tax                                                  | Starter CMS test checks published rates for two countries.                       |

Taxable charges require a matching checkout tax breakdown when tax is due.
The host resolves charges together. The starter applies the store rounding
setting across the custom charges. When taxable host fees are also present, the resolver receives the
server-derived `hostFees` and must return `hostFeeTaxes` for each taxable
host fee. The core preserves fee amounts, classes and rate identities, and
reconciles the replacement taxes with the checkout total. Missing or substituted
allocations fail closed. The CMS resolver first verifies that the original host
fee taxes match the CMS policy, then calculates the host and custom fee lines
together. This can move a rounding unit between fee lines. Custom hosts must
implement the same contract before combining taxable fees.

`packages/core/tests/pos-joint-fee-tax.test.ts` checks quote, cash persistence,
and invalid allocation rejection. The CMS resolver test in
`packages/starter/tests/checkout-proxy.test.ts` checks a rounding unit moving
from a host fee to a custom charge and rejection of incompatible original taxes.

Independent host/device verification remains open. Card
reader, offline, and released-consumer verification remain separate gates.
