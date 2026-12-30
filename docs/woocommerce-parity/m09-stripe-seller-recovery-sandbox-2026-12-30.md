# Stripe seller recovery sandbox verification

On 2026-12-30, the local starter acceptance runner exercised a two-seller Stripe test-mode checkout using the working tree based on `2632d3df798e4ffd1db7d31858468edee1876fad`. The runner and guarded verification helper are included with this evidence. The core implementation was already merged in #728.

| Observation      | Result                                                                                                                           |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Checkout         | USD 100.00 paid through hosted Checkout                                                                                          |
| Notification     | Signed checkout webhook delivered and accepted with HTTP 204                                                                     |
| Seller transfers | Two USD 45.00 transfers observed and bound to the checkout                                                                       |
| Refund           | USD 50.00 partial refund observed as succeeded                                                                                   |
| Seller recovery  | One USD 45.00 transfer reversal created in test mode, read back, and recorded against the refund                                 |
| Replay           | Repeating the recording returned the existing result                                                                             |
| Cleanup          | Original recipient binding metadata restored and verified; manual local event dispatch completed without retries or dead letters |

The runner verified the provider reversal metadata against the host's refund association before authorizing the recording. It reused two active US/USD test recipients. A previous attempt completed the checkout and refund but stopped before creating a reversal because the first movement pass returned submission rather than observation. The successful run reconciled the transfers before recovery.

This proves the local host and Stripe test-mode path for one seller's full transferred share within a partial customer refund. It does not prove bank payout, a live transaction, fresh seller onboarding, split reversals, automatic production scheduling, a released artifact, or Paystack and Flutterwave acceptance.

## Reproduction

With authorized Stripe test credentials in `packages/starter/.env`, a prepared CMS and built packages, run

```sh
TANCOMMERCE_STRIPE_REFUND_CASE=partial TANCOMMERCE_STRIPE_VERIFY_SELLER_RECOVERY=1 node packages/starter/scripts/stripe-marketplace-acceptance-local.mts
```

Complete the printed local hosted Checkout with Stripe's test card. This creates persistent test-mode payment, transfer, refund and reversal records. The runner refuses live keys, verifies recipient and transfer identities, uses a stable idempotency key for reversal submission, and restores temporary recipient metadata. Run only with authorization for those sandbox writes. The recovery flag requires the partial-refund case.

See the [recovery contract](./m09-stripe-manual-seller-recovery.md) and Stripe's [transfer reversal API](https://docs.stripe.com/api/transfer_reversals/create).
