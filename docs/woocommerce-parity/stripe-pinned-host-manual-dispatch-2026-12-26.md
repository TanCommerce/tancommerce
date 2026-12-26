# Stripe sandbox on the prepared CMS pin

On 2026-12-26, the Stripe two-seller acceptance runner passed with the repository's `cms:prepare` output at CMS `41e86d5baadbfb75f15354a5ce45a790b9bb54e6`, including the repository's existing preparation patches. The host used the CMS manual event-dispatch configuration and drained the outbox explicitly. This verifies that configuration with the local starter and Stripe test mode.

The run bound two active US/USD test recipients through TanCommerce onboarding, completed the hosted USD 100.00 checkout, received a signed webhook with HTTP 204, and read back two USD 45.00 transfers. A USD 50.00 partial refund succeeded in Stripe and the TanCommerce ledger recorded one seller recovery requiring manual review. The runner checks provider identities and amounts and retries read-only transfer observation before failing. Test-mode objects persist in Stripe.

The default automatic dispatch configuration failed in a separate run with overlapping nested CMS transactions during onboarding. The host can pass `events: { dispatch: "manual" }` to `createStorefrontCms` and must schedule `runEventDispatch()` in a trusted worker or cron. The runner drains it explicitly. This workaround does not verify automatic dispatch or a deployed host. The CMS transaction issue remains an upstream integration concern.

## Payout observations

On 2026-12-26, read-only Stripe test-mode balance and payout-list requests succeeded for both recipient accounts. Each list contained one older failed USD payout, with failure codes `debit_not_authorized` and `insufficient_funds`. Both payouts predated the checkout transfers. They establish account-level observations only. No payout was created or linked to the checkout.

No successful payout, automatic seller recovery, live payment or released-consumer behavior was verified. The earlier [sandbox record](./stripe-two-seller-refund-sandbox-2026-12-24.md) used a locally modified CMS artifact and remains historical evidence.

## Verification after transactional writes merged

At TanCommerce `fde4d1d7b3fb59ba9e845438145614d2de2f8144` on 2026-12-26, the
same prepared CMS pin and manual-dispatch host completed another USD 100.00
hosted checkout with two reused, verified test recipients. The signed webhook
returned HTTP 204. Stripe readback confirmed two USD 45.00 transfers and a
successful USD 50.00 partial refund. The ledger recorded one seller recovery
requiring manual review. The built workspace passed before the run.

This verifies the merged transactional-write changes in the local sandbox
configuration. Automatic dispatch, a successful payout, seller repayment,
independent hosting and a released consumer remain unverified.

## Sandbox payout attempts

On 2026-12-26, two authorized USD 1.00 test-mode payouts were created on the
connected accounts identified by the matching TanCommerce checkout transfer
group. Both initially returned `pending`. Subsequent Stripe readback returned
`failed` with `debit_not_authorized` for one account and `insufficient_funds`
for the other. Test-mode status, amount and currency were checked on readback.

These are direct Stripe payout observations. Connected-account balances are
fungible, so the payout amounts cannot be attributed to the checkout transfers.
The attempts do not establish successful payouts, seller recovery, or an
end-to-end TanCommerce payout workflow. No live payouts were submitted.
