# Stripe Tax checkout and refund verification

On 2026-12-28, the proposed Stripe Tax slices were composed on a local branch based on main. The checkout fixture exercises a positive exclusive tax calculation, stale quote rejection, account mismatch rejection, verified capture, and recording. The refund fixture exercises verified refund processing and tax reversal dispatch. The calculation, recording and reversal tests also cover invalid provider responses and uncertain outcomes.

The local run passed `vp run build`, `vp check --fix`, and 36 tests across `packages/core/tests/stripe-tax*.test.ts`. A separate run of `order-stripe-refund.test.ts` and `stripe-tax-checkout.test.ts` passed 15 tests. These runs overlap on the checkout test.

The tests use simulated Stripe responses and local CMS storage. They do not establish positive-tax sandbox acceptance, provider refund settlement, production tax registration, or released-host behavior. The available Stripe sandbox returned `not_collecting` for the earlier calculation, as recorded in [PR #540](https://github.com/TanCommerce/tancommerce/pull/540). The composed result must be rerun against merged main after the individual slices land.

Relevant slices are [recording](https://github.com/TanCommerce/tancommerce/pull/541), [settlement](https://github.com/TanCommerce/tancommerce/pull/543), [checkout binding](https://github.com/TanCommerce/tancommerce/pull/544), [reversal](https://github.com/TanCommerce/tancommerce/pull/545), [refund dispatch](https://github.com/TanCommerce/tancommerce/pull/546), [component reversal](https://github.com/TanCommerce/tancommerce/pull/547), and [allocation](https://github.com/TanCommerce/tancommerce/pull/548).
