# Marketplace sandbox recheck

At 2026-12-27 20:34 UTC, the [read-only gate inspection](../../scripts/woocommerce-parity/inspect-provider-sandbox-gates.mjs) ran against the available test credentials. The user authorized sandbox checkout and refund records for both providers.

| Provider    | Observed result                                                                                              | Consequence                                                       |
| ----------- | ------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------- |
| Paystack    | Two test subaccounts in the same inspected account returned unverified. Zero were eligible.                  | Two-seller split checkout and refund verification remain blocked. |
| Flutterwave | No v4 OAuth client credentials were available. The available v3 test key cannot authenticate the v4 adapter. | No v4 checkout, transfer or refund was attempted.                 |

No provider writes were made. No live payments were attempted. The next Paystack run needs two verified eligible test sellers in the same account. The next Flutterwave run needs v4 sandbox OAuth credentials and eligible sender and recipient evidence. Supply credentials through the host's secret configuration, never in documentation or chat.

For each provider, acceptance still requires a TanCommerce-initiated checkout, authenticated notification, independent payment and seller movement readback, refund and the applicable seller recovery outcome. Record unsupported or manual recovery outcomes explicitly. A direct transfer or single-merchant checkout does not establish two-seller parity.
