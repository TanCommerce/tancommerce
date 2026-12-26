# Customer and communication local evidence

The [core index](./core-11-4-1-evidence-index.md) links these limited local
scenarios. Provider delivery, host identity and released artifacts need
separate verification.

| Rows        | Local scenarios                                                                                                                                                                            |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| DIG-01–02   | `digital-download.test.ts` checks private payment-triggered grants, owner access, expiry, unpaid orders and simulated provider settlement. Marketplace downloads are rejected.             |
| REV-01–03   | `review-submission.test.ts` checks purchase eligibility, moderation, publication, ratings, disabled reviews and invalid input. Sorting and complete notification behavior remain separate. |
| MAIL-04     | `stock-notification.test.ts` checks double confirmation, stock transitions, unsubscribe, retry and unauthorized requests.                                                                  |
| PRIV-01–02  | `shopper-privacy-ops.test.ts` and `shopper-order-history.test.ts` cover scoped account export and denied identities. Full erasure and legal retention policies remain separate.            |
| ORD-011–012 | `shopper-order-history.test.ts` and `shopper-privacy-ops.test.ts` cover supported private account history and exports. Host authentication and full account settings remain separate.      |
| ORD-019     | `order-withdrawal.test.ts` covers private intake, deduplication, invalid requests and failed notification retry. Marketplace intake is unsupported.                                        |

Tests are under `packages/core/tests` and run with `vp test --maxWorkers=2`
from the core package. `review-request.test.ts`, `customer-backorder-email.test.ts`
and `abandoned-cart.test.ts` also exercise consent, delivery failure and
recovery. These tests use local fixtures and do not verify external delivery.
