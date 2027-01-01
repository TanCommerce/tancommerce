# Stripe renewal reminder implementation evidence

## Comparison and evidence date

Comparison target: WooCommerce Subscriptions 9.6.0, including the official
[9.6.0 advisory](https://developer.woocommerce.com/2026/12/24/wc-subscriptions-9-6-0-uk-rules/).
The [versioned capability comparison](m10-subscriptions-9-6-0-delta.md) records
the full extension delta and remaining parity gates.
Local evidence recorded 2027-01-01. The licensed extension artifact and
independent source inventory have not been inspected.

## Implemented in TanCommerce

`createStorefrontStripeBilling` accepts server-owned reminder lead times for
yearly, multi-month, and monthly-or-shorter Stripe recurring prices. A second
reminder is accepted only for yearly and multi-month plans. Signed Stripe
subscription reconciliation replaces the private schedule for the current
provider-confirmed renewal. A host-controlled scheduler calls
`processDueRenewalReminders`; the starter exposes the corresponding
`processStripeBillingReminderJob` function without mounting a public route.

The worker leases due records in the private CMS collection, re-reads Stripe's
subscription and upcoming invoice, checks account mode, signup/customer
correlation, automatic collection, the current renewal date and payment method,
and sends through the host mail adapter with a stable key for the reminder and
renewal. When a configured reminder time has already passed but the renewal is
still upcoming, it is due immediately. A changed or manual renewal is cancelled.

## Local verification

| Scenario                                                                                                                                                                                                          | Evidence                                                                                                                     |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Recurring plan grouping and one/two reminder schedules                                                                                                                                                            | `packages/core/tests/stripe-subscription-reminders.test.ts`                                                                  |
| Duplicate signed Stripe subscription event does not duplicate schedule rows                                                                                                                                       | `packages/core/tests/stripe-billing-store.test.ts`                                                                           |
| Duplicate scheduling, late reminder, mail retry and stable delivery key                                                                                                                                           | `packages/core/tests/stripe-subscription-reminder-delivery.test.ts`                                                          |
| Payment method owned by another Stripe customer is rejected before email; corrected ownership can retry                                                                                                           | `packages/core/tests/stripe-subscription-reminder-delivery.test.ts`                                                          |
| Changed renewal period and manual collection are suppressed                                                                                                                                                       | `packages/core/tests/stripe-subscription-reminder-delivery.test.ts`                                                          |
| Staff policy read/write, invalid policy and stale revision are rejected; merchant policy overrides server fallback                                                                                                | `packages/core/tests/stripe-subscription-reminder-settings.test.ts`, `packages/core/tests/stripe-billing-store.test.ts`      |
| Host-sourced billing-country snapshot is stored on signup and cannot change on idempotent retry                                                                                                                   | `packages/core/tests/stripe-billing-store.test.ts`                                                                           |
| Starter resolves country through the server-owned account callback and ignores a form-supplied override                                                                                                           | `packages/starter/tests/stripe-subscription-billing-country.test.ts`                                                         |
| Staff opt-in for UK notices defaults off and is saved under the same revision check as reminder policy                                                                                                            | `packages/core/tests/stripe-subscription-reminder-settings.test.ts`                                                          |
| UK notice rule allows each supported trigger and rejects non-GB, pre-cutoff, non-card, disabled, and second-sequence cases                                                                                        | `packages/core/tests/stripe-subscription-reminders.test.ts`                                                                  |
| Late GB, post-2027-01-01 yearly/trial eligibility stores a 14-day deadline from delivery; retries and duplicate work do not extend it                                                                             | `packages/core/tests/stripe-subscription-reminder-delivery.test.ts`                                                          |
| Staff can manually send and resend an upcoming eligible UK notice; content states refund cancellation deadline in subject and body, resend preserves the original deadline, and closed periods reject new resends | `packages/core/tests/stripe-manual-cooling-off.test.ts`, `packages/core/tests/stripe-subscription-reminder-delivery.test.ts` |
| Staff notice action rejects missing CMS publish permission and a cross-origin POST before Stripe access                                                                                                           | `packages/starter/tests/stripe-staff-cooling-off.test.ts`                                                                    |
| Trial-ending first payment has distinct notice only when Stripe trial end matches the scheduled payment                                                                                                           | `packages/core/tests/stripe-subscription-reminder-delivery.test.ts`                                                          |
| Stripe sandbox discount expiry: previous paid cycle is discounted and upcoming preview is full price                                                                                                              | `m10-stripe-price-increase-research.md`                                                                                      |
| Existing Stripe billing and webhook behavior                                                                                                                                                                      | `packages/core/tests/stripe-billing-store.test.ts`, `packages/core/tests/stripe-subscriptions.test.ts`                       |
| Starter job reports explicit unconfigured state                                                                                                                                                                   | `packages/starter/tests/stripe-subscription-cancellation.test.ts`                                                            |
| Changed-file lint, formatting, types, tests and core package build                                                                                                                                                | Passed locally on 2027-01-01                                                                                                 |
| Starter production build                                                                                                                                                                                          | Passed locally after building the workspace Product Add-Ons and Product Bundles packages                                     |

Recording adapter tests do not prove delivery by a provider or a real host. A
Stripe sandbox test clock confirmed the discount-expiry invoice-line shape used
by the comparison, but the TanCommerce worker has not been run against that
sandbox account or a representative deployed host.

## Remaining Subscriptions 9.6.0 gaps

- Reminder lead times can be read and revision-saved by CMS staff in the
  starter admin page. These settings govern Stripe reminders only.
- A verified Stripe trial ending on the scheduled payment date now receives a
  first-payment notice. Like-for-like recurring price increase comparison has
  local fixtures plus a Stripe sandbox provider observation; additional
  ambiguity/failure cases remain open.
  See the [Stripe price comparison research](m10-stripe-price-increase-research.md).
- UK notice automation is staff opt-in and remains gated on a host-resolved
  `GB` country snapshot, Stripe automatic collection, a Stripe subscription
  start date on or after 2027-01-01, and a verified card. The first reminder
  sequence carries the notice for yearly-or-longer renewals, a matching first
  post-trial payment, or a verified price increase whose previous recurring
  line had a discount. The private reminder row records the 14-day deadline
  from the delivery attempt and uses the stable reminder idempotency key.
- Staff can request an eligible UK notice from the starter subscription list.
  The server action requires staff billing-write permission and same-origin
  POST, then re-reads the private signup and current Stripe subscription. A
  stable request ID deduplicates transport retries. A later deliberate resend
  gets a new delivery key while carrying forward the original cooling-off
  deadline. The message states the refund-cancellation deadline in its subject
  and body, and identifies that a resend keeps the original deadline. A new
  request after that deadline closes is explicitly unsupported. Missing country
  or changed provider evidence also returns an explicit unsupported result.
  Local evidence covers successful send and resend, closed-period rejection,
  and authorization and origin rejection.
- The starter server handler resolves the billing country through the
  authenticated host account callback, validates its country-code shape, and
  ignores client form country fields. Its fixture proves this boundary, but no
  deployed or representative host proves that the callback derives its value
  from a validated billing address. Manual send/resend is supported only for
  the qualifying Stripe automatic-collection/card cases described above.
  Provider-scheduled renewal methods and Paystack/Flutterwave notices remain
  unsupported. This code does not certify legal compliance.
- Paystack and Flutterwave subscription reminders and cooling-off behavior are
  unsupported and have not been inferred from Stripe behavior.
- The configured scheduler and mail adapter have not been verified in a
  representative deployed host. The code has not been verified against a
  released TanCommerce artifact or licensed WooCommerce extension artifact.

Status: implemented and locally verified for the Stripe renewal reminder slice;
the discount-expiry provider behavior is observed in Stripe sandbox. Host
verification, merge, release, and WooCommerce Subscriptions 9.6.0 parity remain
unproven.
