# Checkout Quote and Confirmation

Use the same CMS configuration and host-verified shopper session as the
[private cart operations](./cart.md).

| Operation                     | Method | Input                         | Result              |
| ----------------------------- | ------ | ----------------------------- | ------------------- |
| `tancommerceGetCheckoutQuote` | GET    | Empty object                  | `CheckoutQuote`     |
| `tancommerceConfirmCheckout`  | POST   | `{ quoteVersion, requestId }` | `ConfirmedCheckout` |

Call `/api/cms/v1/ops/tancommerceGetCheckoutQuote`. The response contains `{ result }`
with a version, currency, items with current prices and line subtotals, a merchandise subtotal,
and the previous and current unit prices and currencies for changed lines. Amounts use integer
minor units. Show changes to the shopper before they confirm.

The quote reads the caller's committed cart and currently published catalog. It checks on-hand
stock at the time of the read. The confirmation checks active reservations. The quote excludes
shipping, tax and discounts and has no effects on the cart, inventory, or payment state. Treat
it as a private, non-cacheable response.

| Status | Condition                                                                             |
| ------ | ------------------------------------------------------------------------------------- |
| 400    | Unknown inputs, including cart IDs, shopper IDs, or amounts                           |
| 401    | No verified shopper session                                                           |
| 404    | Missing or withdrawn product or variant, or unavailable catalog pricing               |
| 409    | Empty cart, insufficient stock, incompatible currencies, or unsupported subtotal size |

## Confirm and reserve

After the shopper accepts the displayed quote, post its `version` as `quoteVersion` to
`/api/cms/v1/ops/tancommerceConfirmCheckout`. Generate a UUID as `requestId` for that confirmation
and reuse it if the response is lost. The operation accepts those two fields. The CMS verifies
the shopper and applies its same-origin policy for the write.

TanCommerce recalculates the quote inside a PostgreSQL transaction and compares versions before
holding stock. The response contains the checkout `id`, `status: "reserved"`, `quoteVersion`,
`currency`, merchandise `subtotal`, and ISO `expiresAt`. The 15-minute hold and the accepted
quote are stored together. Repeating the same successful request during the hold returns the
original confirmation. At expiration the stock becomes available again. The stored amount is
the confirmed merchandise subtotal. Stripe initiation, shipping, tax and discount calculation
are subsequent work.

| Conflict reason         | Shop behavior                                             |
| ----------------------- | --------------------------------------------------------- |
| `QUOTE_CHANGED`         | Fetch the current quote and ask the shopper to confirm it |
| `REQUEST_ID_REUSED`     | Use a new request ID for a different quote                |
| `RESERVATION_EXPIRED`   | Fetch the quote for review and start a new confirmation   |
| `STOCK_UNAVAILABLE`     | Tell the shopper reserved stock is currently unavailable  |
| `CART_ALREADY_RESERVED` | Keep the existing hold until it expires                   |

The operation also returns the ordinary quote errors if the current cart cannot be priced.
Confirmation requires the pinned CMS Postgres adapter, including its PGlite development mode.
