# Verify the Private Cart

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
