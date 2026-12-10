# Verify the Private Cart and Checkout Quote

Use Node 22.18+ with Vite+ and pnpm. From a fresh workspace, run:

```sh
vp run cms:prepare
vp install --frozen-lockfile
vp run --filter tancommerce test tests/cart.test.ts
vp run ready
```

The cart tests use the real CMS HTTP handler with PGlite and independent shopper and guest sessions.
They verify an owner can reopen their cart, a second shopper receives their own cart, and a caller
without a verified session receives 401. The tests confirm that a real unpublished record exists
before checking generic CMS get and list for anonymous and non-owner callers. They also cover
price and stock validation, direct writes, publication protection, and concurrent changes.

The same tests populate a cart, edit a published variant through CMS storage, and call
`tancommerceGetCheckoutQuote` with the shopper session. Two units repriced to USD 31.00 and
one at USD 23.00 produce a merchandise subtotal of USD 85.00. The original cart still shows
the amounts recorded when the items were added. The tests cover stale prices, quote versions,
caller isolation, input validation, inventory changes, and mixed currencies.

Stripe test mode is used once the confirmation and payment operations are implemented. The
initial quote can be verified without Stripe credentials.
