# Provider sandbox eligibility gates

On 2026-12-27, the authorized sandbox verification started with read-only
provider checks. The local source revision was `2e9ccf8e`. No live or
sandbox payment, refund, transfer or payout was created in these checks.

| Provider    | Observation                                                                                                                                                                         | Result                                                                                                   |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Paystack    | The test key read two NGN subaccounts. Both reported test domain and active status. The actual `@tancommerce/paystack` seller capability inspection returned `unverified` for both. | No eligible two-seller checkout. Split settlement, refund funding and seller recovery remain unverified. |
| Flutterwave | The local environment has v3 test credentials. The v4 OAuth client ID and secret required by the configured adapter are absent.                                                     | No v4 checkout or transfer request was made. v3 credentials do not establish v4 capability.              |

Paystack's [subaccount guide](https://paystack.com/docs/v2/payments/split-payments/subaccounts)
requires partner bank details to create a subaccount. Its
[verification guidance](https://support.paystack.com/en/articles/2125314)
describes dashboard review. No new bank identity or verification attestation was
invented. [Paystack test mode](https://paystack.com/docs/api/authentication/)
also excludes settlement processing.

Run the read-only inspection from the repository root after building the
workspace with `vp run build`. Supply the test credentials using a private
environment file.

```sh
node --env-file=packages/starter/.env scripts/woocommerce-parity/inspect-provider-sandbox-gates.mjs
```

The script examines at most the first 30 Paystack subaccounts, prints only
aggregate status and never calls a write endpoint. It checks for Flutterwave
v4 credential presence without authenticating. A verified Paystack seller
pair and Flutterwave v4 sandbox credentials and verified recipients are needed
before running the respective integrated checkout, notification and refund
acceptance cases. Provider-specific capabilities and recovery outcomes remain
independent.
