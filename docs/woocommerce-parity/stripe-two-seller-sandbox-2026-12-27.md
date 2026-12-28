# Stripe two-seller sandbox verification

On 2026-12-27, TanCommerce `fb802bd2683ad2d7be9b66bd6eb1cf13ed6fe60b` passed the starter's `stripe-marketplace-acceptance-local.mts` runner twice against Stripe test mode. The prepared local CMS revision was `41e86d5baadbfb75f15354a5ce45a790b9bb54e6`, with the repository's preparation patches and manual event dispatch. The runner drained the outbox explicitly.

| Observation                 | Partial refund                    | Full refund                       |
| --------------------------- | --------------------------------- | --------------------------------- |
| Hosted two-seller checkout  | USD 100.00 paid                   | USD 100.00 paid                   |
| Signed completion webhook   | HTTP 204                          | HTTP 204                          |
| Stripe transfer readback    | Two USD 45.00 transfers           | Two USD 45.00 transfers           |
| Stripe refund readback      | USD 50.00 succeeded               | USD 100.00 succeeded              |
| TanCommerce seller recovery | One seller requires manual review | Two sellers require manual review |

Both runs bound two reused active US/USD test recipients through TanCommerce onboarding. The runner checked the provider results and removed its temporary recipient binding metadata. Test-mode payment objects persist at Stripe. No live payment or payout was made.

The runner passed again on 2026-12-27 against the current TanCommerce PR revision `eee4d84` after the provider-checkout transaction fix. The full-refund run confirmed a USD 100.00 hosted payment, a signed completion webhook with HTTP 204, two USD 45.00 seller transfers, and a succeeded USD 100.00 refund. It reused two active test recipients, removed their temporary binding metadata, and kept seller recovery at `manual_review_required` for both sellers. No live payment or payout was made.

On 2026-12-28, TanCommerce main at `ab8d8bc225f68de61e957eab30b6e430b528021d` passed another full-refund test-mode checkout. A temporary local helper was needed because the Stripe test account had three pre-existing TanCommerce recipient bindings while the checked-in runner only accepts exactly two. The helper reused two active recipients with exact existing TanCommerce binding metadata, saved and restored their original metadata, and did not change tracked source files.

| Observation                 | Current-main run                  |
| --------------------------- | --------------------------------- |
| Hosted two-seller checkout  | USD 100.00 paid                   |
| Signed completion webhook   | HTTP 204                          |
| Stripe transfer readback    | Two USD 45.00 transfers           |
| Stripe refund readback      | USD 100.00 succeeded              |
| TanCommerce seller recovery | Two sellers require manual review |

The test-mode payment objects remain at Stripe. No live payment or payout was made. This run verifies the current-main checkout, webhook, transfer, and refund path with already active recipients. It does not verify fresh onboarding, automatic event dispatch, successful seller repayment, or a checkout-correlated successful payout.

This verifies the local starter configuration and observed refund handling. Fresh provider onboarding, automatic event dispatch, successful seller repayment, a checkout-correlated successful payout, independent host authorization and released-consumer behavior remain unverified. See the [payout attempts and host limitations](./stripe-pinned-host-manual-dispatch-2026-12-26.md). Paystack and Flutterwave require separate provider evidence.

## Current-main acceptance — 2026-12-28

TanCommerce main at `653eda527a58269841fdca6a10be0df78ec0f064` passed the current starter acceptance runner in Stripe test mode after a fresh ordered workspace build. The test platform was a US/USD account in test mode. A read-only account response reported Stripe API version `2020-08-27`. The runner's Stripe V2 recipient evidence calls used API version `2026-11-18.endive`. Account identifiers are omitted.

| Observation                 | Current-main run                                  |
| --------------------------- | ------------------------------------------------- |
| Hosted two-seller Checkout  | USD 100.00 paid                                   |
| Signed completion webhook   | Delivered through Stripe CLI, HTTP 204            |
| Stripe transfer readback    | Two USD 45.00 transfers tied to the source charge |
| Stripe refund readback      | Full USD 100.00 refund succeeded                  |
| TanCommerce seller recovery | Two sellers require manual review                 |

The run used two active US/USD test recipients with active transfer capability. It temporarily cleared their exact existing TanCommerce onboarding-binding metadata so the runner could exercise the current onboarding verification flow. The helper verified restoration of both original metadata values after the test. The local CMS used manual event dispatch and explicitly drained the outbox. Test-mode payment, transfer, and refund objects remain at Stripe. No live payment or payout was made.

This rechecks the two-seller checkout, signed webhook, transfer and full-refund path on the current main revision. It does not establish fresh provider onboarding beyond reused Stripe recipients, automatic host scheduling, successful seller recovery, transfer reversal, or seller repayment.

A later acceptance attempt against TanCommerce revision `eaff3f3` created a Stripe test Checkout session but was not completed before the runner's ten-minute timeout. No test payment was submitted, and that attempt produced no completion webhook, seller transfers, or refund. It is an incomplete rerun and adds no acceptance evidence. The preceding successful run at `653eda5` remains the recorded proof for its source revision. The runner's failure cleanup was subsequently hardened in commit `7a54db8` so recipient metadata restoration errors are reported rather than silently swallowed.

## Latest-main acceptance — 2026-12-28

TanCommerce `origin/main` at `e18ef09362f2a1d48123634101023c4ab6049472` passed the checked-in starter runner in Stripe test mode. The local core package was built before the runner started. The runner reused two active US/USD recipients, verified both seller bindings through TanCommerce onboarding, then restored and checked each original binding after the test.

| Observation                 | Latest-main run                                    |
| --------------------------- | -------------------------------------------------- |
| Hosted two-seller Checkout  | USD 100.00 paid with Stripe's documented test card |
| Signed completion webhook   | Delivered through Stripe CLI, HTTP 204             |
| Stripe transfer readback    | Two USD 45.00 transfers tied to the source charge  |
| Stripe refund readback      | Full USD 100.00 refund succeeded                   |
| TanCommerce seller recovery | Two sellers require manual review                  |
| Local outbox dispatch       | Completed without retries or dead letters          |

The provider payment, transfer, and refund objects are test-mode records. No live payment or payout occurred. The runner used an explicit local outbox dispatch. This does not establish production scheduler behavior, successful seller recovery, transfer reversal, seller repayment, or account-backed Paystack or Flutterwave acceptance. The previously recorded timed-out attempt against `eaff3f3` remains a failed attempt and adds no evidence.
