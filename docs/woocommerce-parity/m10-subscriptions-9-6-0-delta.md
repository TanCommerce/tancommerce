# WooCommerce Subscriptions 9.6.0 reference delta

## Reference and comparison date

On 2026-12-31, the official Marketplace listed WooCommerce Subscriptions 9.6.0.
The official [9.6.0 release advisory](https://developer.woocommerce.com/2026/12/24/wc-subscriptions-9-6-0-uk-rules/)
was published 2026-12-24. It describes configurable renewal reminders and
optional cooling-off notices. The listing and advisory are public references;
they do not provide the licensed 9.6.0 artifact or its complete source/API
inventory. The current artifact and independent inventory review gates remain
open.

## Capability delta

| Reference capability                               | Observed 9.6.0 behavior                                                                                                                                                                                                                                                                                                                                                                 | TanCommerce evidence and gap                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Renewal reminder timing                            | Separate lead times apply to yearly, multi-month, and monthly or shorter plans. A yearly or multi-month plan may have a second reminder. Existing lead-time settings are retained; reminders already inside the lead time can send immediately when enabled. Each reminder is sent once per renewal date.                                                                               | Core accepts per-group server configuration, persists private reminder rows, deduplicates by renewal and sequence, and exposes a host scheduler method. Local tests cover duplicate webhook scheduling, late due times, mail retry, changed renewal suppression, and manual collection suppression. There is no merchant settings UI or revisioned settings operation yet. See [Stripe reminder evidence](m10-stripe-renewal-reminders.md).                                                                                                                                                                        |
| Renewal and trial email content                    | Automatic renewal and trial-ending notices state amount, payment method, next payment or end date, cancellation instructions, and the store email. A renewal notice explicitly identifies an increased upcoming amount.                                                                                                                                                                 | Local Stripe fixtures verify routine renewal content using the upcoming invoice amount, verified default payment method, renewal date, host-provided management URL, and configured store email. A distinct first-payment-after-trial notice is emitted only when Stripe says the subscription is trialing and the trial end matches that scheduled payment. Like-for-like recurring line comparison has local coverage and a sandbox discount-expiry observation; additional failure cases and deployed-host delivery remain open. See [Stripe price comparison research](m10-stripe-price-increase-research.md). |
| UK cooling-off notice                              | An optional notice is sent for an automatically renewing subscription with a UK billing address that started on or after 2027-01-01: at a yearly-or-longer renewal, when a free trial ends and the first payment is due, or when a discount ends and the price increases. A notice gives 14 days from its send date, including when sent late; the operator may also send or resend it. | Stripe signup records now accept an immutable host-sourced billing-country snapshot and bind it to idempotent signup reuse. A local fixture verifies storage and rejects a changed snapshot. No host passes evidence that its checkout country was validated, and eligibility, durable notice/deadline records, manual send/resend, and 14-day deadline behavior are not implemented. UK cooling-off notices remain unsupported.                                                                                                                                                                                   |
| Payment methods with externally scheduled renewals | The advisory says methods that schedule their own renewals do not trigger the automatic cooling-off notice and require the merchant to send it.                                                                                                                                                                                                                                         | Paystack and Flutterwave subscription capabilities are provider-specific. No cross-provider cooling-off behavior is implied; provider-specific trigger and unsupported outcomes need separate verification.                                                                                                                                                                                                                                                                                                                                                                                                        |

## TanCommerce boundary and dependencies

The Stripe renewal reminder slice lives in `tancommerce`; the starter exposes a
host-controlled scheduled-job entry point. The host owns scheduler security,
authentication, billing address collection, route placement, mail provider
credentials, and actual delivery. Reminder lead times are merchant-editable
through staff-authorized, revision-checked CMS settings and a starter admin
page. Cooling-off notices still require verified address and eligibility
evidence. Paystack and Flutterwave subscription behavior remains
provider-specific and unsupported here.

The signed Stripe provider event and its invoice/subscription correlation are
required dependencies for automatic Stripe-triggered messages. Paystack and
Flutterwave must each document whether an equivalent event and required billing
facts are available before claiming support. A timer or a successful local
recording-adapter call alone is not provider or host verification.

## Acceptance evidence required before parity

- Configure and read back separate reminder lead times by plan group, with a
  revision conflict and unauthorized staff write rejected. (Implemented and
  locally verified for the Stripe policy settings.)
- For each eligible renewal, verify one message per configured reminder even
  after duplicate provider notifications and worker retry. A late renewal emits
  one correctly dated reminder; a disabled reminder remains disabled.
- Verify the generated renewal and trial messages use the provider-confirmed
  amount, payment method, date, cancellation action and store contact. Increased
  renewal price is stated only when the verified amount is greater.
- With a verified UK billing address and subscription started on or after
  2027-01-01, verify notices for yearly-or-longer renewal, the first charge after
  a free trial, and an increased first charge after a discount. Verify the exact
  14-day deadline from the actual send time, including a late notice, and safe
  resend without extending the original deadline. The host must supply the
  billing country from its server-validated checkout state; the saved snapshot
  must not be accepted from an untrusted shopper request or changed on signup
  retry.
- Reject or suppress a routine renewal notice for a plan shorter than one year.
  Also reject or suppress notices for a non-UK address, an earlier subscription
  start, a non-automatic renewal, missing or inconsistent billing evidence, and
  an ineligible payment method. A short plan can still qualify for its first
  charge after a trial or price increase after a discount. Do not expose these
  notices as legal-compliance certification.
- Verify provider-specific webhook signatures, account and subscription
  correlation, idempotency, partial/out-of-order event handling, and sandbox
  behavior for each provider that claims support. An unsupported provider path
  must return an explicit unsupported result without creating a notice.
- Verify the behavior through a representative host with its actual mail
  adapter, then against an approved release artifact before making an extension
  parity claim.

The routine Stripe renewal reminder slice is implemented and locally verified;
it is not host verified, merged into a released artifact, or proof of
Subscriptions 9.6.0 parity. The Stripe discount-expiry provider behavior was
observed in sandbox. The licensed source artifact and independent extension
inventory approval remain outstanding. Paystack and Flutterwave
cooling-off/reminder behavior, UK cooling-off notices, representative host
delivery, and released-artifact verification remain open. TanCommerce does not
claim Subscriptions 9.6.0 parity or legal compliance.
