# UCP cart item replacement

The [UCP 2026-04-08 cart capability](https://ucp.dev/2026-04-08/specification/cart/) requires full item replacement on update. Reference reviewed 2026-12-28.

`replaceUcpCartItems` creates or replaces the items of a host-authorized private cart in one revision-checked write. The host must map an opaque cart session to the correct store and owner before calling it. Prices, stock policy and product eligibility come from the catalog. Validation runs before persistence. Existing coupons and destinations are retained on replacement.

[CMS integration tests](../../packages/core/tests/ucp-cart-replacement.test.ts) cover creation, replacement, owner isolation, invalid items and validation failure without partial writes. Wildcard variations requiring attribute selections and empty replacement are unsupported. The host must handle idempotency, consent, session lifecycle, HTTP errors and checkout conversion. This helper does not expose routes or advertise a capability.
