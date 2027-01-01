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

| Reference capability                               | Observed 9.6.0 behavior                                                                                                                                                                                                                                                                                                                                                                 | TanCommerce evidence and gap                                                                                                                                                                                                                                                                                 |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Renewal reminder timing                            | Separate lead times apply to yearly, multi-month, and monthly or shorter plans. A yearly or multi-month plan may have a second reminder. Existing lead-time settings are retained; reminders already inside the lead time can send immediately when enabled. Each reminder is sent once per renewal date.                                                                               | The inspected TanCommerce Stripe subscription surface supports billing state and self-service cancellation, but has no plan-group reminder schedule, reminder deduplication record, or event-specific reminder setting. No 9.6.0 parity evidence exists.                                                     |
| Renewal and trial email content                    | Automatic renewal and trial-ending notices state amount, payment method, next payment or end date, cancellation instructions, and the store email. A renewal notice explicitly identifies an increased upcoming amount.                                                                                                                                                                 | TanCommerce has an injected mail adapter and a separate sender identity setting. No corresponding subscription renewal or trial-ending templates and no setting for these messages were found.                                                                                                               |
| UK cooling-off notice                              | An optional notice is sent for an automatically renewing subscription with a UK billing address that started on or after 2027-01-01: at a yearly-or-longer renewal, when a free trial ends and the first payment is due, or when a discount ends and the price increases. A notice gives 14 days from its send date, including when sent late; the operator may also send or resend it. | Current signup data records owner, Stripe customer, price, email and trial length, but not a verified billing-country snapshot or eligibility record. The current subscription projection does not track notice deadline, notice attempts, or the relevant renewal transition. This behavior is unsupported. |
| Payment methods with externally scheduled renewals | The advisory says methods that schedule their own renewals do not trigger the automatic cooling-off notice and require the merchant to send it.                                                                                                                                                                                                                                         | Paystack and Flutterwave subscription capabilities are provider-specific. No cross-provider cooling-off behavior is implied; provider-specific trigger and unsupported outcomes need separate verification.                                                                                                  |

## TanCommerce boundary and dependencies

The current Stripe subscription flow lives in `tancommerce` and uses the host's
authenticated customer identity and injected mail adapter. A future reminder or
cooling-off flow must derive eligibility from stored, server-verified subscription
and address evidence, bind messages to a stable renewal or trial event, and make
provider capability differences explicit. The starter can expose merchant
settings and customer notices; the host owns authentication, address collection,
route placement, mail provider credentials, and actual delivery. The shared
subscription event and settings boundary is unresolved until provider behavior
and the existing subscriptions specification are reconciled.

The signed Stripe provider event and its invoice/subscription correlation are
required dependencies for automatic Stripe-triggered messages. Paystack and
Flutterwave must each document whether an equivalent event and required billing
facts are available before claiming support. A timer or a successful local
recording-adapter call alone is not provider or host verification.

## Acceptance evidence required before parity

- Configure and read back separate reminder lead times by plan group, with a
  revision conflict and unauthorized staff write rejected.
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
  resend without extending the original deadline.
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

These requirements are a comparison scope only. No Subscriptions 9.6.0 source
artifact, independent extension inventory approval, current provider sandbox
credential set, or representative host delivery evidence was available for this
increment. TanCommerce does not claim Subscriptions 9.6.0 parity or legal
compliance.
