# Checkout Quote Operation

Use the same CMS configuration and host-verified shopper session as the
[private cart operations](./cart.md).

| Operation                     | Method | Input        | Result          |
| ----------------------------- | ------ | ------------ | --------------- |
| `tancommerceGetCheckoutQuote` | GET    | Empty object | `CheckoutQuote` |

Call `/api/cms/v1/ops/tancommerceGetCheckoutQuote`. The response contains `{ result }`
with a version, currency, items with current prices and line subtotals, a merchandise subtotal,
and the previous and current unit prices and currencies for changed lines. Amounts use integer
minor units. Show changes to the shopper. A later confirmation operation will require a fresh
review if the priced cart or payable total has changed.

The quote reads the caller's committed cart and currently published catalog. It checks stock
availability at the time of the read. It excludes shipping, tax and discounts and has no effects
on the cart, inventory, or payment state. Treat it as a private, non-cacheable response.

| Status | Condition                                                                             |
| ------ | ------------------------------------------------------------------------------------- |
| 400    | Unknown inputs, including cart IDs, shopper IDs, or amounts                           |
| 401    | No verified shopper session                                                           |
| 404    | Missing or withdrawn product or variant, or unavailable catalog pricing               |
| 409    | Empty cart, insufficient stock, incompatible currencies, or unsupported subtotal size |
