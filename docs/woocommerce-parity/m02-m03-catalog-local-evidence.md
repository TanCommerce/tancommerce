# Catalog and checkout local evidence

The [core index](./core-11-4-1-evidence-index.md) links the following bounded
local scenarios. These tests do not establish complete host or released behavior.

| Rows                      | Local scenarios                                                                                                                                                             |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CAT-001                   | `catalog-browse.test.ts` and `catalog-discovery.test.ts` exercise published product lookup, ordering and pagination. Product authoring remains a separate check.            |
| CAT-006, CAT-019          | `virtual-product-shipping.test.ts` checks virtual-only and mixed carts. Download grants require separate verification.                                                      |
| CAT-007, CAT-008          | `catalog-stock-visibility.test.ts` covers tracked and untracked stock, backorder visibility and hidden quantities.                                                          |
| CAT-010, CAT-011, CAT-022 | `cart.test.ts` covers server catalog validation, concurrent quantity updates, totals and private cart access.                                                               |
| CAT-014                   | `catalog-visibility.test.ts` and `catalog-discovery.test.ts` cover public, hidden and unpublished products. Password-protected host pages require separate verification.    |
| CAT-017                   | `cart.test.ts`, `stock-hold-checkout.test.ts` and `checkout-payment.test.ts` cover stock holds, backorders and concurrent checkout.                                         |
| CAT-023, CAT-024          | `checkout-payment.test.ts` covers zero-total completion, retry, stock races and paid fulfillment exceptions. Full host field validation and provider flows remain separate. |

Test files are under `packages/core/tests`. Run them from the core package with
`vp test --maxWorkers=2` and the filenames above. The 11.4.1 source delta,
host configuration and released consumer behavior require separate review.

The local run passed 153 tests with three PostgreSQL-only cases skipped.
A separate run against an isolated PostgreSQL 17 instance passed those three
checkout concurrency cases and the coupon usage concurrency case. The provider
fixture simulates Stripe. This is local storage evidence and does not establish
a live provider or deployed host result.
