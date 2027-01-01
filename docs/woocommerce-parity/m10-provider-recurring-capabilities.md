# Provider recurring-payment capability comparison

## Research date and reference scope

Checked 2027-01-01 against the official Paystack and Flutterwave developer
documentation. This research records provider capabilities and boundaries. It
does not establish TanCommerce sandbox behavior, enrollment support, merchant
account eligibility, or Subscriptions 9.6.0 parity.

## Provider behavior

| Provider    | Provider-documented enrollment and recurring behavior                                                                                                                                                                                                                                                                                                                                                                                                                  | Current TanCommerce boundary                                                                                                                                                                                                                                                                                                                                                                                                |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Paystack    | A recurring plan is created in the merchant account. Initial enrollment can attach the plan code to transaction initialization or use the subscription API for an existing reusable authorization. The docs describe card and Nigeria direct debit support. Paystack emits subscription lifecycle and invoice events, including an invoice-created event three days before the next payment. Its Subscriptions guide says failed subscription charges are not retried. | The scoped hosted checkout adapter does not attach a plan code or advertise the `recurring` checkout feature. The standalone payment-provider descriptor and scoped hosted provider keep `subscriptions: false`. Existing `createPaystackSubscriptionClient` provides customer-, plan-, and environment-bound status and management-link operations, not enrollment, invoice persistence, recurring settlement, or dunning. |
| Flutterwave | A recurring payment plan is created in the merchant account and its ID is supplied on the first charge. Flutterwave documents card-only enrollment, provider-managed future charges, provider-sent reminder emails, and three additional attempts at 30-minute intervals after a failed charge. It documents cancellation/reactivation and webhooks for recurring charge outcomes.                                                                                     | The scoped v4 hosted checkout adapter does not attach a payment-plan ID or advertise `recurring`. It keeps `subscriptions: false`. Existing v3 Payment Plan operations verify a subscription, plan, and customer binding and support cancellation/reactivation. They do not implement enrollment, invoice persistence, recurring settlement, or dunning.                                                                    |

Official references checked on 2027-01-01:

- [Paystack Subscriptions](https://paystack.com/docs/payments/subscriptions/)
- [Paystack recurring subscriptions quickstart](https://paystack.com/docs/v2/payments/recurring/subscriptions/quickstart)
- [Paystack webhooks](https://paystack.com/docs/payments/webhooks/)
- [Flutterwave Payment Plans](https://developer.flutterwave.com/docs/recurring-payments/payment-plans), last updated 2026-09-13
- [Flutterwave webhooks](https://developer.flutterwave.com/docs/webhooks), last updated 2026-12-14

## Implications for M10

Paystack and Flutterwave cannot share Stripe's invoice-preview, retry, or
customer-notice assumptions. Paystack's documented no-retry behavior and
Flutterwave's provider-owned retry and reminder behavior require separate
contracts, reconciliation rules, and test evidence. The provider docs describe
provider-managed customer reminders. They do not establish that those reminders
meet WooCommerce Subscriptions' legal-notice content or timing requirements.

Until enrollment, verified provider event correlation, account/customer/plan
ownership, duplicate and out-of-order event handling, and billing-history
reconciliation are implemented and provider-verified, TanCommerce rejects
`recurring` checkout for both providers. This rejection is explicit at the
payment-provider boundary. Package tests establish that their configured
hosted adapters advertise no recurring feature, reject a recurring checkout
requirement, and keep `subscriptions: false`. The existing subscription
management clients remain available only to host integrations that already
possess a verified binding.

No Paystack or Flutterwave subscription sandbox records were created for this
comparison. Provider API shape claims above are sourced from public docs, not a
provider sandbox or host runtime. The existing general checkout and refund
sandbox authorizations do not constitute evidence for subscription enrollment.

## Required evidence before enabling either provider

- Verify merchant account and environment eligibility for plans, enrollment,
  and recurring charges. Do not transfer test-mode behavior to production.
- Verify a sandbox plan can be attached to the initial charge and identify the
  exact provider-confirmed fields used to bind the subscription to the
  TanCommerce signup, customer, plan, amount, currency, and environment.
- Verify signed webhook events for successful, failed, cancelled, and
  out-of-order cycles. Reconcile each payment with provider readback before
  updating order, entitlement, or financial state.
- Exercise duplicate delivery and worker retry idempotency. For Paystack,
  verify failure is surfaced without claiming a provider retry. For Flutterwave,
  verify its retry observations and terminal cancellation outcome without
  attempting a parallel TanCommerce charge.
- Specify supported billing periods, finite duration, trial limitations,
  amount-change handling, cancellation/reactivation behavior, and unsupported
  payment methods per provider.
- Verify provider reminder timing and content independently against the
  WooCommerce 9.6.0 reference before claiming reminder parity. Keep UK
  cooling-off notice eligibility and deadline evidence separate from provider
  billing and reminder events.
- Verify through a representative host and an approved released artifact.

Status: provider capabilities are documented and their recurring checkout
boundary is locally represented. Provider sandbox enrollment, host integration,
and WooCommerce extension parity remain unverified.
