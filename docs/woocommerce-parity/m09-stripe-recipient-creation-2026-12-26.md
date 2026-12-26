# Stripe recipient creation sandbox evidence

On 2026-12-26, a test-key-only run against the local TanCommerce adapter found
that Stripe rejected recipient creation without a contact email with HTTP 400
and `invalid_fields`. The adapter now requires a host-verified contact email
and supplies it to Stripe.

With a persisted synthetic seller intent, Stripe created a US/USD recipient.
Repeating the same creation intent returned the same recipient. Provider
readback verified the seller binding and rejected a different seller. The
transfer capability was `restricted`, so this account did not establish
checkout eligibility. Stripe also returned an onboarding link. Repeating the
link request with the same idempotency key returned a different URL in this
test. Treat links as short-lived secrets and do not assume URL equality.

Playwright reached the Stripe-hosted test page. Its test-phone shortcut
presented a CAPTCHA, so hosted identity verification was not completed.
The test did not activate transfers or prove a payout. It created a persistent sandbox recipient and links. No live
credentials or payments were used. No account IDs, contact addresses, challenge
tokens or link URLs are included here.

To repeat against an authorized test account, build the workspace, set
`STRIPE_SECRET_KEY` to a test key and
`TANCOMMERCE_STRIPE_ONBOARDING_SANDBOX=1`, then run
`node packages/starter/scripts/stripe-recipient-onboarding-sandbox.mts <absolute-private-intent-path>`.
Use an existing directory accessible only to the current user. The intent
contains private challenge data. Reuse the same file for retries within its
deadline. Reconcile expired or uncertain intents before creating replacements.

### API verification attempt

On 2026-12-26, the existing US/USD test recipient was retrieved again with
transfer capability `restricted`. Stripe documents test identity values for
Accounts v2, but the attempted identity update returned HTTP 403. Stripe
reported that `identity.individual.id_numbers` could not be written, likely
because the account had been onboarded through an Account Link or Account
Session. No identity update was established. Hosted onboarding completion,
active transfer capability, and a payout remain unverified.

See [Stripe Connect testing](https://docs.stripe.com/connect/testing?accounts-namespace=v2)
and [Accounts v2 update](https://docs.stripe.com/api/v2/core/accounts/update).
