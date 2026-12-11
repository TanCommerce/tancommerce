# Checkout Quote and Confirmation

Use the same CMS configuration and host-verified shopper session as the
[private cart operations](./cart.md).

| Operation                     | Method | Input                         | Result              |
| ----------------------------- | ------ | ----------------------------- | ------------------- |
| `tancommerceGetCheckoutQuote` | GET    | Empty object                  | `CheckoutQuote`     |
| `tancommerceConfirmCheckout`  | POST   | `{ quoteVersion, requestId }` | `ConfirmedCheckout` |

Call `/api/cms/v1/ops/tancommerceGetCheckoutQuote`. The result includes `currency`, `items`, the
merchandise `subtotal`, and `priceChanges` with the previous and current unit amounts and currencies.
It also includes `adjustments: { shipping, discount, tax }`, `payableAmount`, and the payable review's
`version`. Show the item price changes, adjustment breakdown, and final amount before confirmation.

The host supplies trusted pricing through `stripeCheckout.resolveAdjustments`. This server callback
receives the verified request and repriced merchandise. It supplies zero for each unconfigured
adjustment, includes `shippingMethodId` when a method was selected, and returns `null` when a
configured adjustment or selected method is unavailable. In that case the quote fails with `409`
and cannot be confirmed. Use nonnegative integer minor units in the cart currency for each
adjustment. `payableAmount = subtotal + shipping - discount + tax` must be a positive safe integer
for hosted checkout. The first release accepts only platform-owned sales. Seller allocation and
Connect pricing belong to later slices.

The server binds `version` to the plugin, verified owner, cart revision, currency, exact priced
lines, selected shipping method, and each adjustment and payable amount. A change to any of those inputs invalidates
confirmation, even when the final amount stays the same. The quote checks current on-hand stock.
Confirmation also checks active reservations. Reading the quote has no cart, stock, or payment
effects. Treat the result as private and non-cacheable.

| Status | Condition                                                                                                      |
| ------ | -------------------------------------------------------------------------------------------------------------- |
| 400    | Unknown inputs, including cart IDs, shopper IDs, or amounts                                                    |
| 401    | No verified shopper session                                                                                    |
| 404    | Missing or withdrawn product or variant, or unavailable catalog pricing                                        |
| 409    | Empty cart, insufficient stock, incompatible currencies, unavailable adjustments, or an invalid payable amount |

## Confirm and reserve

After the shopper accepts the displayed quote, post its `version` as `quoteVersion` to
`/api/cms/v1/ops/tancommerceConfirmCheckout`. Generate a UUID as `requestId` for that confirmation
and reuse it if the response is lost. The operation accepts those two fields. The CMS verifies
the shopper and applies its same-origin policy for the write.

TanCommerce recalculates the payable quote inside a PostgreSQL transaction and compares versions
before holding stock. The response contains the checkout `id`, `status: "reserved"`, `quoteVersion`,
`currency`, merchandise `subtotal`, `adjustments`, `payableAmount`, and ISO `expiresAt`.
The 15-minute hold and the accepted payable snapshot are stored together. Repeating the same
successful request during the hold returns the same checkout and confirmed prices. At expiration the stock
becomes available again. The [separate payment operation](./checkout-payment.md#start-or-resume-checkout)
uses that immutable snapshot to start Stripe.

| Conflict reason         | Shop behavior                                             |
| ----------------------- | --------------------------------------------------------- |
| `QUOTE_CHANGED`         | Fetch the current quote and ask the shopper to confirm it |
| `REQUEST_ID_REUSED`     | Use a new request ID for a different quote                |
| `RESERVATION_EXPIRED`   | Fetch the quote for review and start a new confirmation   |
| `STOCK_UNAVAILABLE`     | Tell the shopper reserved stock is currently unavailable  |
| `CART_ALREADY_RESERVED` | Keep the existing hold until it expires                   |

The operation also returns the ordinary quote errors if the current cart cannot be priced.
Confirmation requires the pinned CMS Postgres adapter, including its PGlite development mode.
