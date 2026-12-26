# Grouped product cart selection

The WooCommerce 11.4.1 grouped-product form allows shoppers to select quantities
for several children in one submission. TanCommerce supports published simple
children in a group through the core cart operation and the starter form.

## Acceptance evidence

| Scenario                                                                    | Expected result                                                                                                   |
| --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Select two children                                                         | Server resolves published membership, prices and stock and commits both lines in one revision-checked cart write. |
| Add an existing child                                                       | The requested quantity is added to the existing line and the combined quantity is checked.                        |
| A child is unavailable, outside the group, repeated or violates a cart rule | The entire request fails and the cart remains unchanged.                                                          |
| Submit without a shopper session or from another origin                     | The operation or starter rejects the request.                                                                     |
| Submit an empty or malformed selection                                      | The starter rejects the form.                                                                                     |

Local integration coverage lives in `packages/core/tests/cart.test.ts` and
`packages/starter/tests/cart-quantity.test.ts`. The form also supports ordinary
POST submission and enhances it when the cart drawer is present.

Variable, external and nested grouped children remain outside this slice.
Checkout independently recalculates prices and availability. Hosted browser
verification and release evidence remain outstanding.
