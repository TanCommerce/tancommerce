# Stripe marketplace partial refund verification

The authorized Stripe test-mode run used TanCommerce source `55f98bd` on a clean detached worktree from `origin/main` and the pinned TanStack CMS checkout. It used the starter's `scripts/stripe-marketplace-acceptance-local.mts` with `TANCOMMERCE_STRIPE_REFUND_CASE=partial`. No live payment was made. The script reused two active US/USD test recipients and verified their seller bindings. It did not establish a new end-to-end seller onboarding flow.

| Observation                            | Result                                            |
| -------------------------------------- | ------------------------------------------------- |
| TanCommerce hosted two-seller checkout | Paid USD 100.00                                   |
| Signed Stripe completion webhook       | Delivered and accepted, HTTP 204                  |
| Seller transfers                       | Two transfers of USD 45.00 each                   |
| Provider refund readback               | Partial USD 50.00, succeeded, one seller affected |
| Seller recovery                        | `manual_review_required`                          |

The run completed with `stripe_sandbox_acceptance=passed`. The local harness output is summarized here without credentials, checkout links or account identifiers. The test proves the integrated checkout and observed refund. Successful seller reversal, actual payout, representative-host identity and released artifact remain unverified.

M09 remains open. Verify fresh provider-backed onboarding, representative-host authorization and isolation, correlated payout observation, and seller recovery with residual exposure. The existing full-refund evidence and the 003 all-provider acceptance gate remain independent. This run does not close Paystack or Flutterwave verification or Product Vendors parity.

The [2026-12-27 sandbox runs](./stripe-two-seller-sandbox-2026-12-27.md) verify partial and full refunds against the newer local starter. Seller repayment and successful payout remain unverified.
