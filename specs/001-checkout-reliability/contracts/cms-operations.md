# Checkout CMS Operation Inventory

This inventory describes the checkout-enabled TanCommerce runtime at CMS revision
`41e86d5baadbfb75f15354a5ce45a790b9bb54e6`. The baseline without checkout registers only the
first three operations. The dedicated Stripe webhook and guest-recovery routes use their own
[payment](./checkout-payment.md) and [guest recovery](./guest-order-recovery.md) contracts.

| Operation                             | Method | Authorized caller                                          | Denied caller or scope                                                                      |
| ------------------------------------- | ------ | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `tancommerceGetCart`                  | GET    | Host-verified shopper or guest for their own cart          | Missing shopper identity                                                                    |
| `tancommerceSetCartItem`              | POST   | Host-verified shopper or guest for their own cart          | Missing shopper identity                                                                    |
| `tancommerceGetCheckoutQuote`         | GET    | Host-verified shopper or guest for their own cart          | Missing shopper identity                                                                    |
| `tancommerceConfirmCheckout`          | POST   | Host-verified shopper or guest for their own reviewed cart | Missing shopper identity                                                                    |
| `tancommerceStartCheckout`            | POST   | Owning shopper or guest                                    | Missing identity or another shopper's checkout                                              |
| `tancommerceGetCheckoutStatus`        | GET    | Owning shopper or guest, or authorized admin/editor staff  | Missing identity, another shopper, API-key staff scope, or excluded order scope             |
| `tancommerceCancelCheckout`           | POST   | Owning shopper or guest                                    | Missing identity or another shopper's checkout                                              |
| `tancommerceListCheckoutRecovery`     | GET    | CMS admin or explicitly host-granted staff                 | Shopper, anonymous caller, ungranted staff, API key, or excluded collection scope           |
| `tancommerceRetryPaymentConfirmation` | POST   | CMS admin or explicitly host-granted staff                 | Shopper, anonymous caller, ungranted staff, API key, or excluded payment-confirmation scope |
| `tancommerceRetryFulfillment`         | POST   | CMS admin or explicitly host-granted staff                 | Shopper, anonymous caller, ungranted staff, API key, or excluded order scope                |

Every operation declares CMS registry access as `public`; the actor checks above are performed
inside the operation, using the host's verified shopper identity or the CMS session and host
grant. A staff identity alone does not supply a shopper identity. Other business preconditions,
including cart availability, stock holds, payment evidence, and valid request origin, still apply.

Registered operations are available through the CMS HTTP operation handler and its client calling
that handler. T053 verifies inferred types and equivalent outcomes for those enabled surfaces;
this inventory does not assert that all operation types are already exposed correctly. None of
the ten operation definitions declares `agent`, so the pinned CMS `agentOpSchemas()` does not
include them in its custom agent tools. Consequently they are not exposed through the CMS agent,
MCP, or WebMCP by default. The plugin currently offers no agent-enablement option. Any future
agent action requires an explicit host decision, a named and authorized agent, documented
permissions and audit expectations, and unchanged server authorization and payment checks, as
specified in [the checkout requirements](../spec.md#cms-integration-acceptance-details).

## Review and trusted commerce effects

Editorial proposals use the CMS review queue. Checkout operations commit immediate private
commerce records through CMS storage with attributed actors and revisions. The following
boundaries apply to the current single-tenant checkout.

| Effect                               | Authorization and attribution                                                          | Transaction, retry and audit evidence                                                                                                                                          |
| ------------------------------------ | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Cart mutation                        | Host-verified owner, recorded as `tancommerce-cart`                                    | Revision-checked cart write and CMS audit; repeated quantities converge on the same cart.                                                                                      |
| Confirmation and hold                | Host-verified owner, recorded as `tancommerce-checkout`                                | Cart and variant locks, accepted review and full hold commit atomically; owner and request ID select a stable attempt.                                                         |
| Stripe Session start                 | Owner and active hold, recorded as `tancommerce-checkout`                              | Attempt, account, expiry, options and stable Stripe idempotency key are persisted before the provider request.                                                                 |
| Provider notification and settlement | Verified signature, account, session and capture, recorded as `tancommerce-stripe`     | The event ID deduplicates intake; order, inventory, hold and completion markers commit atomically under stock locks. CMS revisions retain the system actor.                    |
| Cancellation                         | Owner and verified terminal unpaid Stripe evidence, recorded as `tancommerce-checkout` | The hold release and state commit under the stock transaction. Repeated requests return the existing outcome.                                                                  |
| Staff payment or fulfillment retry   | CMS admin or explicit host-granted staff                                               | The staff actor, action, target and result are written to the CMS admin audit; settlement or allocation uses the same transaction and idempotent effects as the original path. |

The pinned CMS documentation has an unresolved governance wording difference. Its
[S3 seam](https://github.com/TanStack/cms/blob/41e86d5baadbfb75f15354a5ce45a790b9bb54e6/docs/architecture/seams.md)
says all writes enter review, while its
[ecommerce integration](https://github.com/TanStack/cms/blob/41e86d5baadbfb75f15354a5ce45a790b9bb54e6/starters/ecommerce-storefront/CMS-INTEGRATION.md)
describes trusted cart and order commits that bypass review. A focused upstream clarification
could define the governance guarantees for immediate transactional operations alongside the
editorial review path.
