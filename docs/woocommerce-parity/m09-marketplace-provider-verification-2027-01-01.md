# Marketplace provider verification refresh

This refresh was completed on 2027-01-01 against `origin/main` at
`48026d1ca6d3ed8c1d062f41e2e5507da8074bd8`.

## Published package and local checks

The npm `latest` tags resolve to `tancommerce@0.16.3`,
`@tancommerce/paystack@0.3.8`, and `@tancommerce/flutterwave@0.3.8`. A fresh
temporary npm consumer installed those exact versions with lifecycle scripts
disabled. `npm ls --depth=0` passed, and `npm audit signatures` verified five
registry signatures and five attestations.

The clean install does not establish runtime compatibility with a blank host.
Importing `tancommerce` fails because npm does not provide the required
`@tanstack/cms-core@0.1.0` peer. A registry lookup for that version returned 404. The CMS peer remains upstream-controlled.

On this main revision, the Paystack adapter suite passed 13 files and 69 tests.
The Flutterwave adapter suite passed 12 files and 59 tests. Both adapter builds
passed. The core payment and marketplace selection passed 55 files, with 451
tests passed, 14 skipped, and no type errors. The core build passed with
ineffective dynamic-import warnings.

## Provider account observations

A read-only Paystack test-account refresh returned HTTP 200 for the subaccount
list and both detailed reads. Both NGN subaccounts are active and unverified.
Each detail record reports the same integration and managing integration. No
payment, payout, or account mutation was attempted. These account records do
not meet the marketplace seller eligibility gate.

No Flutterwave v4 OAuth client pair is configured locally, and no v4 request or
account-backed test was made. The existing v3 credential cannot establish v4
OAuth or marketplace acceptance.

## Acceptance still open

Paystack still needs two eligible, verified test sellers and provider-backed
two-seller checkout, signed notification, settlement, refund, and recovery
evidence. Flutterwave still needs a v4 sandbox sender and two eligible sellers
to exercise checkout, fulfillment transfers, notification, refund, and
recovery. Stripe's current seller-recovery evidence remains in the
[December 30 sandbox report](./m09-stripe-seller-recovery-sandbox-2026-12-30.md).
That report records one seller transfer reversal after a partial refund. It
does not establish bank payout, automatic production scheduling, or released
artifact behavior.

The local Stripe acceptance runner now iterates every positive seller recovery
allocation, verifies idempotent recording for each, and supports the full-refund
two-seller case. Local tests cover batch completion, duplicate seller rejection,
and a later allocation failure. This is implementation evidence only. The
provider-backed result above remains the one-seller partial-refund run until a
new authorized full-refund sandbox run records both reversals.

Package installability, source tests, and build results do not close these
provider-backed acceptance gates.

## 2027-01-02 Stripe sandbox account refresh

At 2027-01-02 01:28:58 UTC, authenticated Stripe CLI 1.57.0 access identified
the active `Strapta` sandbox. A read-only `stripe accounts list --limit 100`
returned three connected US/USD accounts. Two had details submitted, charges
and payouts enabled, and no currently due requirements. One had details
incomplete, charges and payouts disabled, and five currently due requirements.
The sanitized observation is in
[`m09-stripe-sandbox-account-observation-2027-01-02.json`](./m09-stripe-sandbox-account-observation-2027-01-02.json).

No provider objects were created or changed. The list does not bind those
accounts to TanCommerce seller records and does not verify TanCommerce checkout,
transfers, payout observations, refunds, seller recovery, or the released
artifact. The Stripe SDK acceptance runner still requires a sandbox API key in
the local starter environment.

## Candidate provider recheck

On 2027-01-01, the `codex/m13-stock-report-tiebreak-20270101` candidate was
rechecked after fetching `origin/main` at `f5833671efe21527a7d16c9265c50ac561c232d7`.
The Paystack adapter suite passed 13 files and 69 tests. The Flutterwave adapter
suite passed 12 files and 59 tests.

A fresh read-only request with the configured Paystack test key returned HTTP
200 for the subaccount list and both detail reads. Both NGN test subaccounts
remain active and unverified. No payment, payout, write request, or new provider
object was created. The configured Flutterwave values still do not include the
v4 OAuth client ID or client secret. No v4 request was made. These observations
confirm the existing unsupported account outcomes, not provider-backed
two-seller acceptance.

## Sandbox checkout initiation follow-up

Later on 2027-01-01, authorized test-only Paystack and Flutterwave v3 hosted
checkout sessions were created with synthetic customer data. Paystack's
read-only verification reports the session as abandoned. Flutterwave's
read-only verification found no transaction before hosted checkout completion.
Neither payment page was submitted, so no successful test payment or refund
was produced. The complete request and status evidence is in
[m09-paystack-flutterwave-checkout-initiation-2027-01-01.md](./m09-paystack-flutterwave-checkout-initiation-2027-01-01.md).

Current Flutterwave documentation explicitly says card refunds do not work in
Test Mode. Do not close the refund gate based on a test-mode request response.

## 2027-01-02 provider credential and eligibility recheck

At 2027-01-02 01:37 UTC, read-only provider calls used the locally configured
sandbox credentials without copying or recording their values. Paystack returned
HTTP 200 for the test subaccount list and both detailed records. Both records
are NGN and neither is verified. The provider eligibility predicate therefore
has zero qualifying test sellers. No seller, transaction, transfer, payout, or
refund object was created or changed. The result keeps Paystack marketplace
checkout explicitly unsupported for the currently configured seller records.

Flutterwave's configured v3 test credential returned HTTP 200 and provider
status `success` for the NGN balance read. No Flutterwave v4 OAuth client pair is
configured, so no v4 marketplace request was made. A valid v3 read does not
establish v4 authentication, same-account sender and recipient eligibility,
marketplace checkout, transfers, notifications, or refunds. No provider object
was created or changed.

The Stripe full-refund two-seller acceptance attempt created a TanCommerce
hosted test Checkout Session and displayed it for manual test-card completion.
No payment was submitted before the runner's ten-minute wait expired. A
read-only provider check found the session open and unpaid with no PaymentIntent.
The runner did not reach its signed webhook, transfers, refund, or seller
recovery steps. Its cleanup restored the temporary seller-binding metadata.
The unpaid session was then expired through the Stripe test API and read back as
expired. This is an incomplete checkout attempt, not provider-backed acceptance.

## Paystack account recheck — 2027-01-02 03:24 UTC

A read-only request using the configured Paystack test key fetched the
[subaccount list](https://paystack.com/docs/v2/api/subaccount/) and each
individual detail. All three requests returned HTTP 200. Two test-domain NGN
subaccounts remain active, both report `is_verified=false`, and each detail
reports matching integration ownership. Identifiers and bank details are
omitted. Paystack's [subaccount verification guidance](https://support.paystack.com/en/articles/2125314)
describes an indefinite first-payout delay until an authorized dashboard user
verifies a new or changed subaccount. No provider write, checkout, refund, or
payout was attempted. The current account still has no verified seller
destinations for the M09 acceptance gate.

The local starter environment still has no Flutterwave v4 OAuth client ID or
client secret. Its test-shaped v3 secret cannot authenticate v4. No v4 request
was made and no provider object was created or changed.
