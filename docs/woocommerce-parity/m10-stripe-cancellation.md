# Stripe subscription cancellation

The [WooCommerce Subscriptions cancellation guide](https://woocommerce.com/document/subscriptions/customers-view/suspend-cancel-or-remove-an-item/) describes customer cancellation of active subscriptions. [Stripe's cancellation guide](https://docs.stripe.com/billing/subscriptions/cancel) describes cancellation at the end of a billing period. Both were reviewed on 2026-12-26. This increment was scoped against the 9.5.1 Marketplace listing then displayed. The current listing snapshot reports 9.6.0 as of 2026-12-31; no 9.6.0 artifact or independent inventory review is available, so this evidence does not claim compatibility with 9.6.0. See the [9.6.0 reference delta and acceptance gaps](./m10-subscriptions-9-6-0-delta.md).

The starter offers cancellation at period end and reversal before the subscription ends for supported Stripe subscriptions. The host resolves the authenticated customer's Stripe identity. TanCommerce checks the stored signup, account mode, customer, price and subscription metadata before reading or changing Stripe state. Requests use an idempotency key and the result is read back from Stripe. Webhooks continue to reconcile the private CMS record.

| Scenario                                                                            | Evidence                                                                                         |
| ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Active subscription is scheduled to cancel, repeated request, then renewal restored | Core provider-fixture test checks the requested parameters, idempotency key and confirmed state. |
| Another account or customer submits the signup                                      | Core test checks rejection before any Stripe request.                                            |
| Provider returns a different customer or an ended subscription                      | Core test checks rejection and no update.                                                        |
| Cross-origin or signed-out request                                                  | Starter enforces the existing origin and account checks.                                         |

This slice excludes manual renewals, suspension, item changes, custom cancellation dates, subscription schedules and ended subscriptions. It does not establish full WooCommerce Subscriptions parity. Stripe sandbox cancellation and a deployed host flow remain unverified.
