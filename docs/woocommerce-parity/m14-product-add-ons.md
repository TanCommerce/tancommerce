# Product Add-Ons configuration and price resolution

The [official Product Add-Ons guide](https://woocommerce.com/document/product-add-ons/)
was reviewed on 2026-12-29. It describes global groups with optional category
targeting, product groups, global exclusion, multiple choice, checkboxes, text,
uploads, customer-defined prices, quantities, headings and date fields. It also
describes flat, quantity and percentage prices, including discounts. The
[marketplace listing](https://woocommerce.com/products/product-add-ons/) previously
identified 8.8.1 as a candidate. A licensed artifact and independent inventory
approval remain outstanding.

The proposed `@tancommerce/product-add-ons` extension owns its private CMS
configuration, public field projection and server-side selection and price
resolution. TanStack CMS supplies authoring and authorization. Core owns cart,
checkout, tax and order persistence. The current implementation supports
choice, checkbox and text fields and rejects invalid, duplicate, hidden or
missing required selections. Prices use safe integer arithmetic, with percentage
rounding once per merchandise line. Currency mismatches and negative totals
fail closed.

The implementation does not yet connect selections and price adjustments to
cart, checkout, taxes, coupons, refunds, order display or the starter. Uploads,
customer-defined prices, quantity and date fields, headings, option defaults,
presentation modes, imports and extension-specific edge cases remain open.
The percentage basis and rounding are TanCommerce contracts pending executable
reference comparison. No extension parity claim is supported yet.

The [rule tests](../../packages/product-add-ons/tests/rules.test.ts) and
[CMS integration test](../../packages/core/tests/product-add-ons.test.ts) cover
targeting, price modes, invalid input, private configuration and public visibility.
