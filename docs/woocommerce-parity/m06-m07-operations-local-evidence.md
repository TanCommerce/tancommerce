# Order and store operations local evidence

The [core index](./core-11-4-1-evidence-index.md) records these bounded
scenarios. Each row still needs its complete source, host and release review.

| Rows                      | Local scenarios                                                                                                                                                                            |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| ORD-001, ORD-003, ORD-009 | `order-administration.test.ts` and `checkout-transport-parity.test.ts` cover authorized order reads and supported fulfillment transitions. Other transitions remain separate.              |
| ORD-002, ORD-010, ORD-018 | `order-administration.test.ts` covers private notes and staff authorization. General order creation and all role configurations remain separate.                                           |
| ORD-007, CAT-013          | `store-profile-ops.test.ts` covers public store name and private settings authorization. Currency and region configuration remain separate.                                                |
| ORD-016                   | `order-administration.test.ts` covers authorized status reporting. Full order exports remain separate.                                                                                     |
| ORD-020, CAT-012          | `guest-order-recovery.test.ts` covers saved-email guest recovery and repeated requests. Account registration and host identity remain separate.                                            |
| MAIL-02                   | `customer-order-confirmation.test.ts` covers paid, completed and recorded-refund notices, retry and unsupported marketplace cases. Other event types remain separate.                      |
| TAX-05                    | `tax-class-checkout.test.ts`, `tax-class-configuration.test.ts` and `catalog-tax-profile.test.ts` cover published classes and invalid references.                                          |
| INT-02, INT-16            | `checkout-transport-parity.test.ts` compares supported CMS HTTP and typed-client operations, including denied and invalid requests. Complete REST and Store API coverage remains separate. |
| SHIP-18, SHIP-19          | `cart.test.ts` covers destination changes, saved selections and revalidation. Host display and transport configuration remain separate.                                                    |
| PAY-18                    | `checkout-payment.test.ts` covers zero-total completion and idempotent retry without contacting Stripe.                                                                                    |

Run the named files from `packages/core` with `vp test --maxWorkers=2`.
These tests use local storage and provider fixtures. They do not establish
production host, provider or released-artifact behavior.
