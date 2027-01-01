# M05 existing unpaid order payment

## Comparison and outcome

PAY-21 compares TanCommerce with WooCommerce 11.4.2's order-payment page and payment handler. WooCommerce's tagged [`form-pay.php`](https://github.com/woocommerce/woocommerce/blob/11.4.2/plugins/woocommerce/templates/checkout/form-pay.php) submits an existing order for payment. The tagged [`WC_Form_Handler::pay_action`](https://github.com/woocommerce/woocommerce/blob/11.4.2/plugins/woocommerce/includes/class-wc-form-handler.php) verifies the order key, checks that the order still needs payment, rejects checkout drafts, validates the payment method, and processes payment against the persisted order.

TanCommerce exposes `tancommerceStartExistingOrderPayment` through its existing provider-checkout operation family. The current shopper identity comes from the host's `resolveOwner` callback. TanCommerce re-reads the order and checkout attempt and derives the payable amount from persisted order evidence. The starter account order page lets the shopper discover configured hosted providers and start payment for an unpaid on-hold order.

## Local evidence

Core tests cover eligibility and refusal for foreign stores, cancelled or paid orders, changed order and pricing totals, changed checkout totals, released or expired checkout state, and an already-started provider request. The provider-operation integration test covers shopper ownership, server-derived amount, changed-total refusal before initialization, idempotent retry, provider reconciliation, paid-order persistence, and no second inventory decrement. The starter screen test verifies that an unpaid on-hold order exposes the payment action.

Focused checks passed locally on 2027-01-01. The core provider checkout suites passed, the new existing-order target tests passed, the starter shopper-order screen suite passed, scoped `vp check` passed for the changed core files, and the core package built. The starter route's test passed after the UI change. These are local fixture results. No external merchant host or payment-provider sandbox has been exercised for this capability.

## Boundary and limitations

- `tancommerce` owns order-state and amount reconciliation, shopper ownership checks through the configured host callback, payment-attempt identity, and settlement.
- The host owns shopper identity, route mounting, provider credentials, and provider configuration.
- Configured provider adapters own their provider calls and verification.
- The current operation accepts only an existing unpaid bank-transfer or cheque order with an on-hold status. Cash on delivery and other order shapes fail closed.
- Only configured hosted provider routes are available. Marketplace orders are explicitly unsupported. The starter's built-in `stripeCheckout` path is not wired into this existing-order operation, so an app must configure the provider-checkout integration to expose a method here.
- An existing provider attempt is reused idempotently. An ambiguous provider result remains unresolved and does not create a second payment attempt. A deliberate replacement after definitive provider failure is not implemented.
- The order model has no independent expiration timestamp. A released, expired, cancelled, paid, malformed, or total-mismatched state fails closed where persisted state records it. This does not establish a time-based order-expiration policy.
- Local verification does not prove payment acceptance, redirect behavior, webhook delivery, refund behavior, inbox delivery, or a released artifact.

## Claim gate

PAY-21 is recorded as bounded local evidence, not full parity. A broader parity assessment requires coverage of the unsupported order and provider shapes, an explicit order-expiry policy, host verification of the mounted route and shopper authorization, provider sandbox verification of success and ambiguous failure outcomes, and consumer verification of the released package and starter artifact.
