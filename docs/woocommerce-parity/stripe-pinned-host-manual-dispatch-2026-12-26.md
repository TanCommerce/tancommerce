# Stripe sandbox on the prepared CMS pin

On 2026-12-26, the Stripe two-seller acceptance runner passed with the repository's `cms:prepare` output at CMS `41e86d5baadbfb75f15354a5ce45a790b9bb54e6`, including the repository's existing preparation patches. The host used the CMS manual event-dispatch configuration and drained the outbox explicitly. This verifies that configuration with the local starter and Stripe test mode.

The run bound two active US/USD test recipients through TanCommerce onboarding, completed the hosted USD 100.00 checkout, received a signed webhook with HTTP 204, and read back two USD 45.00 transfers. A USD 50.00 partial refund succeeded in Stripe and the TanCommerce ledger recorded one seller recovery requiring manual review. The runner checks provider identities and amounts and retries read-only transfer observation before failing. Test-mode objects persist in Stripe.

The default automatic dispatch configuration failed in a separate run with overlapping nested CMS transactions during onboarding. The host can pass `events: { dispatch: "manual" }` to `createStorefrontCms` and must schedule `runEventDispatch()` in a trusted worker or cron. The runner drains it explicitly. This workaround does not verify automatic dispatch or a deployed host. The CMS transaction issue remains an upstream integration concern.

No payout, automatic seller recovery, live payment or released-consumer behavior was verified. The earlier [sandbox record](./stripe-two-seller-refund-sandbox-2026-12-24.md) used a locally modified CMS artifact and remains historical evidence.
