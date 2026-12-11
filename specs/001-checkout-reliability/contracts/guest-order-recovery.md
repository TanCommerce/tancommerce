# Guest Order Recovery Contract

This planned host surface implements FR-001 and FR-011. It uses server-verified guest classification
from checkout and the private paid-order and credential records in the [data model](../data-model.md).
Route placement remains with the host. The following paths describe the starter.

| Host route                   | Method | Input                                                  | Response                                                                                                                                       |
| ---------------------------- | ------ | ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `/checkout/recovery/request` | POST   | `{ orderReference, email }`                            | `202` with one generic acknowledgement for well-formed requests                                                                                |
| `/checkout/recovery`         | GET    | The emailed link places its secret in the URL fragment | A confirmation screen without order data                                                                                                       |
| `/checkout/recovery/redeem`  | POST   | `{ token }`                                            | Set a secure order-scoped grant cookie and redirect to the recovered order on success. Return a generic invalid-or-expired response otherwise. |
| `/checkout/recovery/order`   | GET    | A valid grant cookie                                   | The paid order's shopper-safe line, amount, and fulfillment details                                                                            |

## Request and email

Enqueue the same private request for eligible and ineligible well-formed input. Use the same
outward response for unmatched email, unknown order, unpaid or account-owned order, and requests
suppressed by delivery throttling. A request response contains no order, recipient, or delivery
details. Apply throttling before dispatch with store-scoped keys that behave consistently for
known and unknown orders.

Hosts with guest recovery enabled collect the shopper email during Stripe Checkout and persist it
from the verified Session. If email evidence is temporarily unavailable, preserve payment
settlement and reconcile the email through a trusted Stripe read before issuing a link.
The worker reads the order's verified guest designation and the email captured during checkout.
It compares the submitted email's keyed digest to that recorded address, then uses the configured
`setMailAdapter` instance to send to the stored address. Enable the starter recovery surface with
an explicit mail adapter, a configured HTTPS storefront origin, and a server-only lookup key.
Construct recovery links from that origin. A delivery retry issues a fresh token and revokes the
previous unused issuance for the same request. A request whose link was already redeemed needs no
further delivery.

## Redeem and read the order

The link expires 15 minutes after issuance. Opening the page does not consume it. Use the explicit
confirmation POST, validate the token digest and expiry under lock, and atomically mark the link
redeemed while issuing the order-scoped grant. Only one concurrent redemption can succeed.

The grant expires 30 minutes after redemption. Order reads derive the order ID from the grant.
The grant authorizes only that paid order and conveys no cart, refund, staff, or general shopper
session permission. Set private responses to `no-store` and the recovery page's referrer policy
to `no-referrer`. Keep credentials and email addresses out of logs and outbound telemetry.

[OWASP recovery guidance](https://cheatsheetseries.owasp.org/cheatsheets/Forgot_Password_Cheat_Sheet.html)
