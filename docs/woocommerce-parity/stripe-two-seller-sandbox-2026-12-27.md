# Stripe two-seller sandbox verification

On 2026-12-27, TanCommerce `fb802bd2683ad2d7be9b66bd6eb1cf13ed6fe60b` passed the starter's `stripe-marketplace-acceptance-local.mts` runner twice against Stripe test mode. The prepared local CMS revision was `41e86d5baadbfb75f15354a5ce45a790b9bb54e6`, with the repository's preparation patches and manual event dispatch. The runner drained the outbox explicitly.

| Observation                 | Partial refund                    | Full refund                       |
| --------------------------- | --------------------------------- | --------------------------------- |
| Hosted two-seller checkout  | USD 100.00 paid                   | USD 100.00 paid                   |
| Signed completion webhook   | HTTP 204                          | HTTP 204                          |
| Stripe transfer readback    | Two USD 45.00 transfers           | Two USD 45.00 transfers           |
| Stripe refund readback      | USD 50.00 succeeded               | USD 100.00 succeeded              |
| TanCommerce seller recovery | One seller requires manual review | Two sellers require manual review |

Both runs bound two reused active US/USD test recipients through TanCommerce onboarding. The runner checked the provider results and removed its temporary recipient binding metadata. Test-mode payment objects persist at Stripe. No live payment or payout was made.

The runner passed again on 2026-12-27 against the current TanCommerce PR revision `eee4d84` after the provider-checkout transaction fix. The full-refund run confirmed a USD 100.00 hosted payment, a signed completion webhook with HTTP 204, two USD 45.00 seller transfers, and a succeeded USD 100.00 refund. It reused two active test recipients, removed their temporary binding metadata, and kept seller recovery at `manual_review_required` for both sellers. No live payment or payout was made.

This verifies the local starter configuration and observed refund handling. Fresh provider onboarding, automatic event dispatch, successful seller repayment, a checkout-correlated successful payout, independent host authorization and released-consumer behavior remain unverified. See the [payout attempts and host limitations](./stripe-pinned-host-manual-dispatch-2026-12-26.md). Paystack and Flutterwave require separate provider evidence.
