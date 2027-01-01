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

## Current read-only account recheck

On 2027-01-02, the checked-in inspection script was run against the current
local starter configuration. It returned two Paystack test subaccounts with
both seller capability statuses `unverified` and zero eligible sellers. The
script made account reads only and did not create or update provider objects.
The local configuration still has no Flutterwave v4 OAuth client pair, so no
v4 request was made. This keeps Paystack two-seller and Flutterwave v4
marketplace acceptance gates open.

## Stripe two-seller checkout and partial-refund recheck

On 2027-01-02, the checked-in Stripe marketplace acceptance runner was run from
the provider sandbox worktree based on `origin/main` at
`aba8f02b2cab3a6cc13575d5b8f23c9da5d5ba51`. The runner reused two active US/USD
Stripe test recipients, verified both seller bindings, created a TanCommerce
two-seller checkout, and completed the hosted Checkout with a Stripe test card.
The runner observed a paid USD 100.00 payment, a delivered signed webhook with
HTTP 204, and two USD 45.00 seller transfers.

The runner then requested a USD 50.00 partial refund. Stripe reported the
refund as succeeded. TanCommerce recorded USD 45.00 seller recovery for the
affected seller and a repeated recovery request returned the same recorded
result. The runner exited successfully with `stripe_sandbox_acceptance=passed`.
This is sandbox provider evidence for the tested partial-refund path and
idempotent one-seller recovery outcome.

This run does not establish full-refund recovery for both sellers, bank payout
arrival, Stripe payout timing, live-mode behavior, or released-package behavior.
It does not close the Paystack or Flutterwave gates. Those remain subject to
their provider-specific credentials, eligibility and verification outcomes.

## Stripe full-refund and two-seller recovery recheck

Also on 2027-01-02, the same runner was executed in `full` refund mode against
the same `origin/main` base and reused Stripe sandbox recipients. TanCommerce
created and completed a new USD 100.00 two-seller hosted checkout. The signed
webhook was delivered with HTTP 204, and Stripe reported two USD 45.00 seller
transfers.

The full USD 100.00 refund succeeded. TanCommerce recorded USD 90.00 of seller
recovery across both sellers, and repeated recovery requests returned the same
results for both allocations. The runner exited successfully with
`stripe_sandbox_acceptance=passed`, `kind=full`, and `seller_count=2`. Together
with the partial-refund run above, this verifies the provider sandbox full and
partial refund outcomes and seller-recovery idempotency for the tested cases.

Neither refund run observes bank payout arrival or timing, proves live-mode or
released-artifact behavior, or closes Paystack and Flutterwave acceptance.

After the full-refund run, read-only Stripe Connect payout-list requests for
the two reused seller accounts each returned two test payouts, all with
`failed` status. The newest listed payouts predate the checkout. No payout
record attributable to either tested checkout appeared in those account lists,
and the account-level balance snapshot is not attributable to a specific
TanCommerce order. This records the sandbox payout observation without treating
transfer creation or account balance as payout settlement evidence.
