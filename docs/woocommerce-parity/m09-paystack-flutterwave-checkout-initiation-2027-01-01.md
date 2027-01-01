# Paystack and Flutterwave sandbox checkout initiation evidence

**Date:** 2027-01-01  
**Scope:** Provider API sandbox checkout-session creation and read-only status checks.  
**Environment:** Test credentials only. No live transaction or funds were involved.

## Results

| Provider    | Checkout-session evidence                                                                                                        | Read-only payment status                                                                                                                                              | Refund evidence                                                                                                            |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Paystack    | `POST /transaction/initialize` returned HTTP 200 for a synthetic NGN 100.00 checkout. Reference `tc-parity-1798825838658`.       | `GET /transaction/verify/{reference}` returned HTTP 200 and status `abandoned`. No successful payment exists.                                                         | Not attempted because no successful payment exists. Paystack documents refunds against a previous successful transaction.  |
| Flutterwave | `POST /v3/payments` returned a hosted checkout link for a synthetic NGN 100.00 checkout. Reference `tc-parity-1798825838658-fw`. | `GET /v3/transactions/verify_by_reference` returned HTTP 400 before a transaction was completed. No transaction record or successful payment was available to verify. | Not attempted because no successful payment exists. Flutterwave also documents that card refunds do not work in Test Mode. |

The checkout sessions were created through direct provider API calls with synthetic customer data. This proves that the configured test credentials can initialize provider checkout sessions. It does not prove a TanCommerce-hosted checkout, a completed payment, webhook delivery, provider adapter fulfillment, or marketplace settlement.

The hosted payment pages were not submitted. Browser policy requires a user handoff before completing a payment action, even where the session is for testing. No payment authorization was attempted. The abandoned Paystack session and unused Flutterwave hosted link may remain in the respective test accounts.

## Acceptance interpretation

- Paystack test-key initialization is provider-verified for session creation only. A completed test-card transaction, signature-verified notification, refund outcome, marketplace split, and seller recovery remain unverified.
- Flutterwave v3 test-key initialization is provider-verified for hosted-link creation only. Completion, notification handling, refunds, seller transfers, and v4 OAuth marketplace behavior remain unverified.
- Flutterwave card refunds are an explicit unsupported test-mode outcome per current provider documentation. Test-mode API acceptance must not be represented as a completed card refund.
- No result here changes the existing requirement for two eligible Paystack seller destinations or a Flutterwave v4 sandbox sender and eligible sellers.

## Provider sources

- [Paystack transaction initialization and verification](https://paystack.com/docs/api/transaction/)
- [Paystack test payment and refund scenario cards](https://paystack.com/docs/payments/test-payments/)
- [Paystack refund requirements](https://paystack.com/docs/payments/refunds/)
- [Flutterwave Standard hosted checkout](https://developer.flutterwave.com/docs/collections-inflow/flutterwave-standard)
- [Flutterwave transaction verification by reference](https://developer.flutterwave.com/api/transactions/verify-transaction-with-tx-ref)
- [Flutterwave Test Mode payment testing](https://developer.flutterwave.com/docs/testing)
- [Flutterwave refund limitations in Test Mode](https://developer.flutterwave.com/docs/payment-operations/refunds)
