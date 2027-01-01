# Marketplace sandbox recheck

At 2026-12-27 20:34 UTC, the [read-only gate inspection](../../scripts/woocommerce-parity/inspect-provider-sandbox-gates.mjs) ran against the available test credentials. The user authorized sandbox checkout and refund records for both providers.

| Provider    | Observed result                                                                                              | Consequence                                                       |
| ----------- | ------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------- |
| Paystack    | Two test subaccounts in the same inspected account returned unverified. Zero were eligible.                  | Two-seller split checkout and refund verification remain blocked. |
| Flutterwave | No v4 OAuth client credentials were available. The available v3 test key cannot authenticate the v4 adapter. | No v4 checkout, transfer or refund was attempted.                 |

No provider writes were made. No live payments were attempted. The next Paystack run needs two verified eligible test sellers in the same account. The next Flutterwave run needs v4 sandbox OAuth credentials and eligible sender and recipient evidence. Supply credentials through the host's secret configuration, never in documentation or chat.

For each provider, acceptance still requires a TanCommerce-initiated checkout, authenticated notification, independent payment and seller movement readback, refund and the applicable seller recovery outcome. Record unsupported or manual recovery outcomes explicitly. A direct transfer or single-merchant checkout does not establish two-seller parity.

## Recheck on 2026-12-31

The approved sandbox verification was rechecked before attempting provider writes.
No local `.env` file or provider credential was available. Repository-level
GitHub Actions secrets and variables were also absent. The existing read-only
gate script returned `test_credentials_unavailable` for Paystack and
`v4_oauth_credentials_unavailable` for Flutterwave. No provider request or
sandbox record was created.

Local evidence was refreshed on the same source revision. The Paystack package
suite passed 13 files and 70 tests, the Flutterwave package suite passed 12
files and 59 tests, and the integrated marketplace recovery selection passed
6 files and 15 tests. These suites use test doubles. They establish local
adapter and state-machine behavior only, not provider-hosted checkout, payment,
refund, transfer or payout outcomes.

The sandbox gate remains open. To run it, private server-side configuration
must provide a Paystack test key and two eligible verified test subaccounts in
the same account, plus Flutterwave v4 sandbox OAuth credentials and eligible
sender and recipient setup. Do not use v3 credentials for the v4 adapter. Once
configured, verification must still use TanCommerce checkout, authenticated
provider notifications, independent payment and seller-movement readback,
refund and the provider-specific seller recovery path. No live operation is
part of this evidence.
