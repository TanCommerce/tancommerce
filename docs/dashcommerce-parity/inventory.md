# DashCommerce parity inventory

This comparison uses [DashCommerce revision `9ac5eb3`](https://github.com/emdashCommerce/dashcommerce/tree/9ac5eb33160aa713e1402b03d6b9d6961c0910c1) and TanCommerce main at `bfdb9f57`. Open pull requests are delivery evidence. Provider sandbox evidence applies to the behavior described in each test.

## Subscription work

| Behavior | TanCommerce evidence | Remaining work |
| --- | --- | --- |
| Account discovery and renewal estimates | Merged [#485](https://github.com/TanCommerce/tancommerce/pull/485) and [#453](https://github.com/TanCommerce/tancommerce/pull/453) | [#507](https://github.com/TanCommerce/tancommerce/pull/507) adds canceled history with Stripe sandbox evidence. Review pagination separately. |
| Pause and resume | Manual pause and resume merged in [#449](https://github.com/TanCommerce/tancommerce/pull/449). Automatic resume merged with Stripe test-clock evidence in [#498](https://github.com/TanCommerce/tancommerce/pull/498). | Post-merge [CI](https://github.com/TanCommerce/tancommerce/actions/runs/52161368472), CodeQL, and Actions security passed. |
| Invoice history and refund reconciliation | [#499](https://github.com/TanCommerce/tancommerce/pull/499) merged owner-scoped invoice history. [#503](https://github.com/TanCommerce/tancommerce/pull/503) reconciles a verified partial refund and shows the total in that history. | Refund reconciliation was rebased onto main. Its combined billing store test passed, including the transition from pending to succeeded. Verify hosted CI and staff access to refund evidence separately. |
| Immediate cancellation | Host-controlled opt-in with sandbox evidence in [#500](https://github.com/TanCommerce/tancommerce/pull/500). | Land after CI. The host policy accounts for Stripe's effect on automatic collection of finalized invoices for that customer. |
| In-place plan changes | DashCommerce has a provider action for changing the Stripe subscription item's price. TanCommerce's subscription ownership check currently requires the original signup price. | [#505](https://github.com/TanCommerce/tancommerce/pull/505) adds host-approved same-currency, same-interval fixed prices without proration. Stripe sandbox confirmed unchanged billing period and the new renewal estimate. Broader plan configurations remain open. |
| Access recovery | DashCommerce supports refreshing an emailed management link. TanCommerce offers the signed-in account list and a host sign-in return URL. | Compare first-access and recovery flows end to end before deciding whether a commerce-owned email link is needed. |
| Non-Stripe subscription lifecycle | TanCommerce exposes Paystack hosted management and Flutterwave readback and cancellation for existing subscriptions. [#360](https://github.com/TanCommerce/tancommerce/pull/360) captures the sandbox limits. | Check provider capability and retry Paystack hosted management and Flutterwave cancellation acceptance when provider access permits. |

Primary comparisons are the [public subscription routes](https://github.com/emdashCommerce/dashcommerce/blob/9ac5eb33160aa713e1402b03d6b9d6961c0910c1/packages/core/src/routes/subscriptions-public.ts), [lifecycle actions](https://github.com/emdashCommerce/dashcommerce/blob/9ac5eb33160aa713e1402b03d6b9d6961c0910c1/packages/core/src/subscriptions/lifecycle.ts), and [invoice refund attribution](https://github.com/emdashCommerce/dashcommerce/blob/9ac5eb33160aa713e1402b03d6b9d6961c0910c1/packages/core/src/subscriptions/invoice-refunds.ts).

## Remaining comparison areas

The [reference feature list](https://github.com/emdashCommerce/dashcommerce/blob/9ac5eb33160aa713e1402b03d6b9d6961c0910c1/README.md#whats-in-the-box) identifies the next areas to audit. A row stays open until supported configurations and behavioral evidence are recorded.

| Area | Comparison required |
| --- | --- |
| Catalog and pricing | Confirmed gap in per-product and per-variant price maps and shopper-selected checkout currency. See below. |
| Checkout and tax | Hosted and embedded payment, wallet eligibility, customer identity, regional rates, and optional Stripe Tax. |
| Fulfillment | Zone rules, package pricing, shipping classes, marketplace booking, and tracking updates. Relay and Fez sandbox runs require test accounts and remain pending. |
| Order and customer operations | Refunds, customer history, and address management. The reference checkout draft stage maps to TanCommerce checkout attempts and settlement. See below. |
| Store operations | Promotions, stock holds and backorders, download grants, review moderation, and reports. |
| Marketplace and messaging | Seller order email [#508](https://github.com/TanCommerce/tancommerce/pull/508) and Stripe seller activation email [#509](https://github.com/TanCommerce/tancommerce/pull/509) have fixture evidence and await CI. Audit seller invitations, payout notifications, and external delivery separately. |
| Host integration | Starter coverage, CMS admin and storefront extension surfaces, and optional mail and newsletter integrations. |

Close each confirmed gap with implementation and evidence, or record a product decision or external blocker with the evidence needed to resolve it.

## Catalog and order audit

- DashCommerce checkout [resolves product and variation prices in the cart currency](https://github.com/emdashCommerce/dashcommerce/blob/9ac5eb33160aa713e1402b03d6b9d6961c0910c1/packages/core/src/routes/checkout.ts#L174) and reports lines that lack a price in that currency. TanCommerce catalog variants expose a single `price: Money` and catalog price ordering requires a single currency. The starter's currency presentation settings format money. [#512](https://github.com/TanCommerce/tancommerce/pull/512) adds server-owned currency-specific catalog prices with existing single-price documents as the default. [#513](https://github.com/TanCommerce/tancommerce/pull/513) carries the selection through durable cart and quote state and covers missing prices. [#514](https://github.com/TanCommerce/tancommerce/pull/514) adds the starter selector. The production-built starter repriced USD 12.00 to EUR 14.00 and retained EUR after reload. The Stripe sandbox session readback showed EUR 14.00, card eligibility, and unpaid status. The card form did not render during the automated run. Payment and settlement in EUR remain unverified, as does a variation-specific browser fixture. Core tests reject confirmation of the previous currency quote and persist a zero-total EUR variation order with its chosen attributes.
- DashCommerce creates a [checkout draft keyed to the payment attempt](https://github.com/emdashCommerce/dashcommerce/blob/9ac5eb33160aa713e1402b03d6b9d6961c0910c1/packages/core/src/routes/checkout.ts#L524). TanCommerce stores the corresponding unpaid attempt in `checkout-store.ts` and settles it through `checkout-settlement.ts`. An admin-authored draft order would be a separate behavior and needs a distinct reference before it can count as a gap.


## Stripe checkout and tax audit

- The pinned DashCommerce [hosted checkout enables Stripe Tax for exclusive pricing](https://github.com/emdashCommerce/dashcommerce/blob/9ac5eb33160aa713e1402b03d6b9d6961c0910c1/packages/core/src/routes/checkout.ts#L966). TanCommerce currently disables automatic tax in its Stripe adapter and settles against the server-confirmed payable amount. The remaining work includes trusted tax calculation before confirmation, Stripe session and order reconciliation for the same amount, and sandbox coverage for taxable, tax-exempt, and address-change cases. Enabling the adapter flag alone could move the amount away from the confirmed quote.
- DashCommerce also supports an [embedded PaymentIntent checkout](https://github.com/emdashCommerce/dashcommerce/blob/9ac5eb33160aa713e1402b03d6b9d6961c0910c1/packages/core/src/routes/checkout.ts#L368). The current TanCommerce Stripe storefront starts a hosted Checkout Session. An embedded path needs its own payment intent lifecycle with the same quote and inventory reservation controls, settlement from verified provider evidence, and a sandbox card and authentication flow.


Stripe sandbox preflight returned active Tax settings and no active tax registrations. A USD 12.00 California calculation succeeded with zero exclusive tax and Stripe returned `not_collecting`. A positive-tax acceptance test needs an applicable registration in a dedicated sandbox. The preflight did not change Tax settings or registrations. The [Stripe Tax API](https://docs.stripe.com/tax/custom) distinguishes checkout calculation from recording the completed taxable transaction. The integration needs to retain provider calculation evidence with the confirmed quote, record and reconcile it on verified settlement, and account for reversals.
