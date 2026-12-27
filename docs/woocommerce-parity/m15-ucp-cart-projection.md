# UCP cart response projection

The [UCP 2026-04-08 cart schema](https://ucp.dev/2026-04-08/schemas/shopping/cart.json) and [cart capability](https://ucp.dev/2026-04-08/specification/cart/) define cart response fields and signed totals. Reference reviewed 2026-12-28.

`projectUcpCart` maps a fresh, server-priced checkout quote and host-authorized variant titles to the supported cart response. The host supplies an opaque owner-bound ID. The helper checks currency, duplicate variants, line arithmetic and the payable total. It rejects inclusive-tax quotes and unsupported price shapes. Discounts are shown at cart level.

[Tests](../../packages/core/tests/ucp-cart-projection.test.ts) cover reconciliation, invalid inputs and a locally priced CMS cart. The host still owns consent, identity and session isolation, mutation validation, expiry, HTTP routing and checkout conversion. No UCP endpoint is installed or advertised by this helper. Provider and released-host conformance remain open.
