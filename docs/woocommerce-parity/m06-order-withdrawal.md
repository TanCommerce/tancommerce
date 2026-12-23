# M06 order withdrawal intake

The [WooCommerce 11.4.1 withdrawal module](https://github.com/woocommerce/woocommerce/tree/11.4.1/plugins/woocommerce/src/Internal/OrderWithdrawal) and [customer guide](https://woocommerce.com/document/customer-order-withdrawal/) were compared on 2026-12-23. The guide describes an opt-in public form, full or item-specific requests, matching by order number and billing email, manual review of unmatched requests, notifications, and an informational warning for older orders. Submitting does not cancel an order or issue a refund.

## Scope and ownership

Core owns private intake, matching, duplicate suppression, the internal order note, and staff review. TanStack CMS supplies private collections, operations, permissions, and the event outbox. The starter provides a review-and-confirm form at `/withdraw-order` and a staff queue at `/admin/order-withdrawals`. The host supplies admission control, queue authorization, and the mail adapter. Online intake is disabled until the host configures it.

Configure `orderWithdrawal` in `tancommerce` or `createStorefrontCms` with the exact storefront origin, merchant email recipients, an `admit` callback, and an `authorizeReview` callback. Admission must enforce durable per-client and per-email limits using trusted host request metadata. Review authorization must grant access to the entire store queue and recheck the grant within the supplied transaction. Staff also need CMS read permission, and publish permission to mark a request reviewed. Supply a server-side mail adapter for notifications and surface the form link in the storefront or order messages. Customer and merchant notifications can each be disabled through `notifyCustomer` and `notifyMerchant`.

## Acceptance

| Scenario                                                                                    | Expected result                                                                                                            |
| ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Guest submits matching order number and billing email                                       | One private request and one internal order note are recorded. The shopper receives a generic acknowledgment.               |
| Email or order number does not match                                                        | The same public response is returned. Staff see a request needing manual matching and no order note is added.              |
| Matching order is older than 14 days or in any order status                                 | Intake remains available. The staff warning advises checking delivery and policy when the creation date is known.          |
| Matched request is repeated                                                                 | No second request, note, or notification is created.                                                                       |
| Invalid email confirmation, missing item details, cross-origin request, or denied admission | The request is rejected before any write.                                                                                  |
| Shopper or unauthorized staff access the queue                                              | Access is denied. Generic CMS collection reads remain private.                                                             |
| Notification delivery fails                                                                 | The durable request remains available for review. The CMS outbox retries notifications using stable mail idempotency keys. |

Local evidence is in `packages/core/tests/order-withdrawal.test.ts` and `packages/starter/tests/order-withdrawal-form.test.tsx`. The core tests exercise CMS storage and operations. A host must verify its own durable limiter, staff grants, mail delivery and retry configuration before release.

## Limits

This implementation supports a single store and rejects marketplace checkout configuration. It does not provide WooCommerce's inbox notification, merchant-editable email templates or a legal eligibility decision. The age warning uses order creation time, which can precede delivery. Outbox delivery is asynchronous and may retry an already accepted message when the mail adapter does not enforce idempotency. WooCommerce's documented form can fail synchronously when an enabled email fails. Staff review records acknowledgment only and never changes order or payment state. Host and provider verification and a released artifact remain open. This slice does not close M06, M08, or the full core parity claim.
