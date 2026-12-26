# Provider account observations — 2026-12-26

Read-only provider checks on 2026-12-26 used the test credentials configured in
the local starter environment. This record contains no credential values,
provider account identifiers, or personal details.

| Provider    | Observed result                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Remaining acceptance                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Stripe      | The configured `sk_test_` key returned HTTP 200 from `GET /v1/account` and `GET /v1/accounts?limit=100`. The platform response reported US, USD, charges enabled, and payouts enabled. It omitted `livemode`. Two listed recipient accounts returned HTTP 200 from `GET /v2/core/accounts/:id` using API version `2026-11-18.endive`. Both reported `livemode=false`, open status, US/USD, applied recipient configuration, and active Stripe transfer capability. | On 2026-12-26, the local acceptance runner completed a two-seller US$100.00 checkout from source revision `62805739183ce3de6a0c12303fec9ddeebed61d0`. The signed Stripe webhook returned HTTP 204, two US$45.00 seller transfers were read back, and a full US$100.00 refund was observed as succeeded. Durable seller recovery was `manual_review_required`; no transfer reversal or seller repayment was established. The local CMS background cron dispatcher also logged overlapping nested-transaction failures, so scheduled recovery remains unverified. A separate prepared-CMS test verified the manual-dispatch host configuration and partial refund. See [Stripe two-seller sandbox evidence](stripe-two-seller-refund-sandbox-2026-12-26.md) and [prepared-CMS Stripe evidence](stripe-pinned-host-manual-dispatch-2026-12-26.md). |
| Paystack    | The configured `sk_test_` key returned HTTP 200 from `GET /subaccount?perPage=30` and both individual subaccount reads. Two subaccounts reported `domain=test`, NGN, and `active=true`. Both reported `is_verified=false`.                                                                                                                                                                                                                                         | A 2026-12-14 single-merchant checkout and signed webhook are recorded in the earlier resume history. The two unverified subaccounts do not establish eligible seller destinations. Two-seller split settlement, marketplace refund, and recovery remain unverified for this account.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Flutterwave | The local configuration contains the v3 `FLUTTERWAVE_SECRET_KEY` and webhook secret. It has no v4 OAuth client ID or client secret. No v4 request was made.                                                                                                                                                                                                                                                                                                        | A v4 OAuth sandbox account is required to verify the v4 checkout, signed notification, refund, and the gated two-seller fulfillment-transfer path.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

## Published npm versions observed

Registry metadata queried on 2026-12-26 returned the following dist-tags and
peer requirements.

| Package                    | `latest` | `alpha`          | Peer requirement             |
| -------------------------- | -------- | ---------------- | ---------------------------- |
| `tancommerce`              | `0.4.0`  | `0.1.0-alpha.15` | `@tanstack/cms-core` `0.1.0` |
| `@tancommerce/paystack`    | `0.1.4`  | `0.1.0-alpha.9`  | `tancommerce` `0.4.0`        |
| `@tancommerce/flutterwave` | `0.1.4`  | `0.1.0-alpha.9`  | `tancommerce` `0.4.0`        |

The current `latest` adapters declare the same core peer version and their
READMEs use `pnpm add @tancommerce/paystack@latest` and
`pnpm add @tancommerce/flutterwave@latest`. A registry-only `npm install` of
these three packages in a fresh consumer fails because `@tanstack/cms-core@0.1.0`
is not published on npm. The [core installation guide](../core-usage-reference.md#add-tancommerce-to-an-existing-cms-app)
builds the compatible CMS peer packages from source. On 2026-12-26, a clean
temporary npm consumer installed the published core `0.4.0` and both adapters
`0.1.4` alongside local tarballs for CMS core, API, and PostgreSQL storage from
source revision `41e86d5baadbfb75f15354a5ce45a790b9bb54e6`. `npm install` and
`npm ls --depth=0` both passed. This verifies npm installation in the documented
source-pinned host setup. Workspace manifests on `origin/main` are ahead of the
current registry tags. The open Changesets release PR has not published its
proposed versions.

A follow-up consumer smoke imported `tancommerce`, `@tancommerce/paystack`,
and `@tancommerce/flutterwave` through `tsx` after the npm install. It found the
core entry point and the published hosted-provider, Paystack client, and
Flutterwave transfer-adapter exports. A plain Node 26 import reached the CMS
peer's TypeScript source export and stopped because Node does not strip
TypeScript under `node_modules`; this smoke therefore verifies the documented
TypeScript-aware consumer toolchain rather than bare-Node loading.

These observations do not enable marketplace routing by themselves. Provider
capabilities remain disabled until the corresponding account, seller ownership,
payment, refund, and recovery evidence has passed.
