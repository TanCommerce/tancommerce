# Provider account observations

On 2026-12-23, read-only requests used the test keys configured in the local
starter environment. No credentials, account identifiers or personal details
are recorded here. The requests did not initiate payments or transfers.

| Provider    | Observed result                                                                                                                                                                          | Remaining acceptance                                                                                                                                                                   |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Stripe      | `GET /v1/account` returned HTTP 200. The configured key had the test prefix. The US platform account reported charges and payouts enabled. The response omitted `livemode`.              | Platform flags do not establish seller onboarding, actual payouts, a two-seller checkout or partial refund recovery. The account's default API version was not independently captured. |
| Paystack    | `GET /subaccount` returned HTTP 200 and two subaccounts. Both individual `GET /subaccount/:id_or_code` responses returned HTTP 200, `domain=test`, currency NGN and `is_verified=false`. | Neither subaccount establishes an eligible verified seller. Hosted checkout, authentic notification, split, settlement, refund and recovery remain unverified.                         |
| Flutterwave | The local configuration had no v4 OAuth client ID and secret. No v4 request was made.                                                                                                    | A v4 test account and credentials are needed for provider-specific checkout, signature, split, refund and recovery observations.                                                       |

The Stripe and Paystack observations establish account access only. The
2026-12-16 TanCommerce two-seller Stripe checkout is recorded separately in
`specs/003-african-payment-providers/quickstart.md`. That record includes a
signed completion event, two transfers and a full refund readback. A direct
provider object cannot establish a TanCommerce checkout or seller recovery.

References include [Stripe account retrieval](https://docs.stripe.com/api/accounts/retrieve)
and the [Paystack subaccount API](https://paystack.com/docs/api/subaccount/).
The provider-specific integration contracts and the exact hosted-checkout,
webhook and reconciliation requirements remain in
`specs/003-african-payment-providers/` and
`specs/005-woocommerce-parity/`.
