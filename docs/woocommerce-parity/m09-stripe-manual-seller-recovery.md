# Stripe marketplace seller recovery

A succeeded customer refund can require recovery of a previously transferred seller share. The server can record an externally completed Stripe transfer reversal with `recordStripeMarketplaceSellerRecovery`. This operation performs read-only Stripe requests and never creates a reversal.

The host must authorize the actor and independently verify that the supplied reversal belongs to the specified refund. The authorization callback receives the stored refund ID, seller, amount and currency and runs again inside the recording transaction. Return the authenticated actor ID only when that association has been verified. Keep this operation on a trusted server and never expose an unrestricted callback or accept an actor from the browser.

The operation verifies the platform account and mode, original transfer, seller destination, source charge, transfer group and movement metadata. It then retrieves the specific reversal and checks its transfer, currency and exact allocated amount. A transfer's aggregate reversed amount alone cannot establish the refund association. The current operation supports one exact reversal per seller allocation per refund. Split reversals and unverified associations remain manual review.

If the provider later reports that the refund failed or was canceled, the recorded reversal remains in the history and the status returns to manual review. A repeated recording of the same reversal is idempotent. Conflicting or unavailable evidence is not recorded. The refund status distinguishes manual review, partial recording, and complete recording. Recording a reversal does not establish a bank payout or prove that funds reached the platform bank account.

Provider references

- [Retrieve a transfer](https://docs.stripe.com/api/transfers/retrieve)
- [Retrieve a transfer reversal](https://docs.stripe.com/api/transfer_reversals/retrieve)

The [Stripe sandbox acceptance](./m09-stripe-seller-recovery-sandbox-2026-12-30.md) also verifies one recorded seller reversal after an integrated partial refund. Local unit tests use simulated Stripe responses. A host must independently verify its authorization and association records and exercise the actual provider before claiming host or provider verification.
