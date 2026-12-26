# Stripe two-seller sandbox acceptance — 2026-12-26

Observed in Stripe test mode against TanCommerce source revision
`62805739183ce3de6a0c12303fec9ddeebed61d0`, based on `origin/main`. The run
used the local starter acceptance runner
[`stripe-marketplace-acceptance-local.mts`](../../packages/starter/scripts/stripe-marketplace-acceptance-local.mts).
The runner refuses non-test secret keys and verifies test-mode payment state.
No live payment credentials were used.

## Observed result

- Two eligible US/USD test recipients were bound to separate sellers.
- The browser completed a US$100.00 hosted Checkout with the Stripe test card
  `4242 4242 4242 4242`.
- The matching signed Stripe completion webhook was delivered to the local
  endpoint and returned HTTP 204.
- Stripe readback confirmed a paid USD 100.00 payment and two USD 45.00 seller
  transfers.
- The full USD 100.00 marketplace refund was submitted and read back as
  succeeded.
- The durable refund record reported `manual_review_required` for recovery of
  both sellers. This run does not establish transfer reversal or seller
  repayment.
- The acceptance runner verified removal of the temporary seller-binding
  metadata from both test recipients.

## Repeat run — 2026-12-26

The acceptance runner was repeated from TanCommerce workspace revision
`1293ef92dd56807bbd7a4c0ad7f3ab9eb0da6490`. Its payment implementation matched
the fetched `origin/main` revision `c3d48386eb147bb8dd057a3868ba73bd054d28de`.
The runner reused two active US/USD test recipients and verified both seller
bindings before starting checkout.

- The browser submitted a USD 100.00 sandbox checkout, and the matching signed
  webhook returned HTTP 204.
- Stripe readback confirmed a paid USD 100.00 payment and two USD 45.00 seller
  transfers.
- The full USD 100.00 refund was read back as succeeded.
- The durable refund status still reported `manual_review_required` for both
  seller recoveries.
- The runner cleared the temporary seller-binding metadata from both test
  recipients before exiting successfully.

## Fresh checkout run — 2026-12-26

The acceptance runner completed a further fresh browser checkout from TanCommerce
workspace revision `55f98bd0787e6a27bd4a88d4b295637415ceb6e3`. The payment,
marketplace, and runner files exercised by this test match `origin/main` at
`b2fa5da2c75f77384be1ba62ea5154483b8d5f04`; the differences at the workspace
revision are catalog sale-display changes. The runner reused two active US/USD
test recipients and verified the separate seller bindings before checkout.

- Stripe's hosted sandbox checkout completed for USD 100.00.
- The signed completion webhook was accepted by the local endpoint with HTTP 204.
- Stripe readback confirmed payment and two USD 45.00 seller transfers.
- A full USD 100.00 marketplace refund was read back as succeeded.
- The durable refund state continued to require `manual_review_required` for
  recovery of both sellers.
- The runner verified cleanup of temporary seller-binding metadata and completed
  local event dispatch before reporting success.

## Limitations

These runs prove the local test-mode marketplace flow on the stated source
revisions. They do not prove a live payment, a deployed host integration, or
production scheduler behavior. During local startup in earlier runs, the pinned
CMS background cron dispatcher repeatedly logged an overlapping
nested-transaction error. Checkout, webhook settlement, transfers, and refunds
completed, but scheduled recovery should be verified separately before relying
on it. Seller transfer reversal or repayment after a customer refund also
remains unresolved and requires manual review.

Paystack and Flutterwave provider-account acceptance remains open. Paystack's
available sandbox subaccounts are not verified, and the available Flutterwave
secret is v3-only while the adapter's marketplace transfer flow requires v4
OAuth access. See the [provider account observations](m09-provider-account-observation-2026-12-26.md).
