# Paystack and Flutterwave sandbox checkout initiation evidence

**Date:** 2027-01-01
**Scope:** Provider API sandbox checkout-session creation and read-only status checks.
**Environment:** Test credentials only. No live transaction or funds were involved.

## Results

| Provider    | Checkout-session evidence                                                                                                                                                                                                         | Read-only payment status                                                                                                                                                                                                             | Refund evidence                                                                                                                                                                    |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Paystack    | Earlier API initialization returned HTTP 200 for a synthetic NGN 100.00 checkout. On 2027-01-01, the TanCommerce test harness created another NGN 100.00 hosted checkout and the Paystack Test-mode “Success” flow was completed. | `GET /transaction/verify/{reference}` returned HTTP 200, `status=success`, `amount=10000`, `currency=NGN`, and `domain=test`. The TanCommerce order remained pending because no signed webhook reached the temporary local endpoint. | A test-mode partial refund request for NGN 50.00 was accepted and read back with `domain=test`, `status=pending`, and `amount=5000`. It is not recorded as a completed refund.     |
| Flutterwave | `POST /v3/payments` returned a hosted checkout link for a synthetic NGN 100.00 checkout. Reference `tc-parity-1798825838658-fw`.                                                                                                  | `GET /v3/transactions/verify_by_reference` returned HTTP 400 before a transaction was completed. No transaction record or successful payment was available to verify.                                                                | No refund was attempted because there is no completed transaction. The configured account has v3 credentials only, and Flutterwave documents card-refund limitations in Test Mode. |

The earlier checkout sessions were created through direct provider API calls with synthetic customer data. The 2027-01-01 Paystack result used the TanCommerce checkout harness and browser-hosted provider test flow. It proves the provider accepted a test payment and the read-only transaction verification returned the expected amount and currency. It does not prove TanCommerce order settlement, signed webhook delivery, seller allocation, or marketplace settlement.

The 2027-01-01 Paystack test payment and partial refund request may remain in the test account. The temporary tunnel, browser session, and private checkout state were stopped and removed after recording the result. No live payment or live refund was made.

## Acceptance interpretation

- Paystack test-key initialization and one hosted test transaction are provider-verified. The partial refund is still `pending`, and no signature-verified notification or TanCommerce order settlement was observed. The marketplace split and seller recovery remain unverified. A 2027-01-01 read-only subaccount check found the NGN destination active but unverified, with matching `integration` and `managed_by_integration` values. It is ineligible as a seller destination.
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
