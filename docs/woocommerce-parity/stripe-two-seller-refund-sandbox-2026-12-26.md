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

## Limitations

This proves the local test-mode marketplace flow on the stated source revision.
It does not prove a live payment, a deployed host integration, or production
scheduler behavior. During local startup, the pinned CMS background cron
dispatcher repeatedly logged an overlapping nested-transaction error. The
checkout, webhook settlement, transfers, and refund still completed, but
scheduled recovery should be verified separately before relying on it.

Paystack and Flutterwave provider-account acceptance remains open. Paystack's
available sandbox subaccounts are not verified, and the available Flutterwave
secret is v3-only while the adapter's marketplace transfer flow requires v4
OAuth access. See the [provider account observations](m09-provider-account-observation-2026-12-26.md).
