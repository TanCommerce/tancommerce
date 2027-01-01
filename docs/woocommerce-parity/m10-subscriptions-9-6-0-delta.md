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

| Reference capability                               | Observed 9.6.0 behavior                                                                                                                                                                                                                                                                                                                                                                                          | TanCommerce evidence and gap                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Renewal reminder timing                            | Separate lead times apply to yearly, multi-month, and monthly or shorter plans. A yearly or multi-month plan may have a second reminder. Existing lead-time settings are retained; reminders already inside the lead time can send immediately when enabled. Each reminder is sent once per renewal date.                                                                                                        | Core accepts per-group server configuration, persists private reminder rows, deduplicates by renewal and sequence, and exposes a host scheduler method. Staff can read and revision-save policy in the starter admin. Local tests cover duplicate webhook scheduling, late due times, mail retry, changed renewal suppression, and manual collection suppression. See [Stripe reminder evidence](m10-stripe-renewal-reminders.md).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Renewal and trial email content                    | Automatic renewal and trial-ending notices state amount, payment method, next payment or end date, cancellation instructions, and the store email. A renewal notice explicitly identifies an increased upcoming amount.                                                                                                                                                                                          | Local Stripe fixtures verify routine renewal content using the upcoming invoice amount, verified default payment method, renewal date, host-provided management URL, and configured store email. A distinct first-payment-after-trial notice is emitted only when Stripe says the subscription is trialing and the trial end matches that scheduled payment. Like-for-like recurring line comparison has local coverage and a sandbox discount-expiry observation; additional failure cases and deployed-host delivery remain open. See [Stripe price comparison research](m10-stripe-price-increase-research.md).                                                                                                                                                                                                                                                                                                                                                     |
| UK cooling-off notice                              | An optional notice is sent for an automatically renewing subscription with a UK billing address that started on or after 2027-01-01: at a yearly-or-longer renewal, when a free trial ends and the first payment is due, or when a discount ends and the price increases. A notice gives 14 days from its send date, including when sent late; the operator may also send or resend it while the period is open. | Staff can opt in, default off. Core gates automatic notices on a GB signup snapshot, Stripe automatic collection, eligible Stripe start date, card payment method, and qualifying yearly renewal, matching trial end, or discounted prior line followed by a verified increase. Staff can manually send or resend within these same Stripe eligibility boundaries. The subject and body state the refund-cancellation deadline. Private rows record the deadline, and request and delivery keys make retries idempotent. A deliberate resend preserves the original deadline, and a new resend after the period is closed is rejected. Local tests cover trigger exclusions, late delivery, resend deadline preservation, closed-period rejection, and staff authorization/origin rejection. The starter resolves country server-side and ignores form overrides, but real host validation of that callback remains unverified. Non-Stripe methods remain unsupported. |
| Payment methods with externally scheduled renewals | The advisory says methods that schedule their own renewals do not trigger the automatic cooling-off notice and require the merchant to send it.                                                                                                                                                                                                                                                                  | Paystack and Flutterwave subscription capabilities are provider-specific. No cross-provider cooling-off behavior is implied; provider-specific trigger and unsupported outcomes need separate verification.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |

## TanCommerce boundary and dependencies

The Stripe renewal reminder slice lives in `tancommerce`; the starter exposes a
host-controlled scheduled-job entry point and staff settings page. The host
owns scheduler security, authentication, billing address collection and
validation, route placement, mail provider credentials, and actual delivery.
Reminder lead times and the off-by-default UK notice option are editable
through staff-authorized, revision-checked CMS settings. Paystack and
Flutterwave subscription behavior remains provider-specific. See the
[provider recurring-capability comparison](m10-provider-recurring-capabilities.md)
for their documented differences and current unsupported TanCommerce boundary.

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
- For the staff action, reject requests without staff billing-write permission,
  from a cross-origin request, or for a signup whose UK snapshot or current
  Stripe evidence is missing or no longer eligible. Verify repeated transport
  requests with the same request ID do not send twice. A deliberate resend with
  a new request ID may send again while the original period is open, but must
  preserve the original 14-day deadline. The subject and body must state that
  the subscriber may cancel for a refund until that date. A new resend after
  the deadline must return an explicit unsupported result. Current local
  evidence covers the eligible automatic-collection Stripe path, closed-period
  rejection, and the authorization/origin denial paths.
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
- Keep Paystack and Flutterwave subscription support disabled until each has
  separately verified plan enrollment, provider event reconciliation, and
  provider-specific retry and reminder behavior. The current capability
  boundary is covered in the [provider comparison](m10-provider-recurring-capabilities.md).
- Verify the behavior through a representative host with its actual mail
  adapter, then against an approved release artifact before making an extension
  parity claim.

The Stripe reminder and eligible staff send/resend slices are implemented and locally verified;
it is not host verified, merged into a released artifact, or proof of
Subscriptions 9.6.0 parity. The Stripe discount-expiry provider behavior was
observed in sandbox. The licensed source artifact and independent extension
inventory approval remain outstanding. Paystack and Flutterwave subscription
enrollment and cooling-off/reminder behavior, representative host
delivery, and released-artifact verification remain open. TanCommerce does not
claim Subscriptions 9.6.0 parity or legal compliance.
