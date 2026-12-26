# Stripe two-seller refund sandbox evidence

The later [prepared-pin run with manual event dispatch](./stripe-pinned-host-manual-dispatch-2026-12-26.md) records the supported host configuration and its limitations.

Observed 2026-12-24 against the TanCommerce local starter and Stripe test mode. The acceptance runner is [`stripe-marketplace-acceptance-local.mts`](../../packages/starter/scripts/stripe-marketplace-acceptance-local.mts). It rejects non-test Stripe keys and verifies the Checkout Session is not live; all provider reads and writes use that test key.

## Executed outcomes

| Scenario            | Stripe/provider observation                                                                                                                             | TanCommerce durable observation                                                                                                               | Result                              |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| Two-seller checkout | One USD 100.00 Checkout payment succeeded; a signed Checkout webhook returned HTTP 204; two distinct seller transfers were read back at USD 45.00 each. | Checkout was reconciled to a paid order and the configured server-side 10% commission produced the two transfer amounts.                      | Passed locally in Stripe test mode. |
| Full refund         | Stripe refund readback was USD 100.00, `succeeded`, and tied to the checkout charge and PaymentIntent.                                                  | Refund status was `observed`; seller recovery was `manual_review_required` for both sellers.                                                  | Passed locally in Stripe test mode. |
| Partial refund      | A second checkout used the first seller’s USD 50.00 line. Stripe refund readback was USD 50.00 and `succeeded`.                                         | Refund status was `observed`; seller recovery was `manual_review_required` for one seller. The other seller had no allocation in this refund. | Passed locally in Stripe test mode. |

The partial case is repeatable with `TANCOMMERCE_STRIPE_REFUND_CASE=partial`; the default remains the full-refund scenario. Both paths exercise the TanCommerce reservation, provider refund dispatch, provider readback and durable refund status. The test runner output does not expose Stripe object IDs or secrets.

```sh
TANCOMMERCE_STRIPE_REFUND_CASE=partial node --experimental-strip-types packages/starter/scripts/stripe-marketplace-acceptance-local.mts
```

## Evidence boundary and remaining work

- **Specified:** the marketplace refund contract and seller recovery state are represented in TanCommerce code and this acceptance runner.
- **Implemented:** two-seller checkout, server-derived transfer amounts, refund reservation, Stripe refund dispatch and durable recovery status are in the tested source revision.
- **Locally verified:** the above scenarios completed with the local starter, Stripe test API and signed Stripe CLI webhook.
- **Provider verified:** Stripe test-mode readbacks confirmed the charge, transfers and successful full and partial refund objects.
- **Host verified:** limited to the local starter. The local run used a built TanStack CMS storage artifact from an unmerged local dispatch-deferral change based on CMS commit `41e86d5`; the pinned CMS runtime rejected nested transactions before checkout creation. This run is not verification against a released or otherwise unmodified pinned CMS host.
- **Released:** no release or production-host verification is claimed.

These results do not prove a seller payout, automatic transfer reversal, seller repayment or completed seller recovery. `manual_review_required` is the explicit outcome. No live payments were made. Stripe test objects persist in the sandbox account; the runner clears its temporary onboarding metadata from the reused test recipients.

The run is not a WooCommerce core or Product Vendors extension parity claim. It verifies only the stated TanCommerce two-seller flow and refund outcomes.
