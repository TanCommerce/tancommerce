# Product Add-Ons configuration and price resolution

The [official Product Add-Ons guide](https://woocommerce.com/document/product-add-ons/)
was reviewed on 2026-12-29. It describes global groups with optional category
targeting, product groups, global exclusion, multiple choice, checkboxes, text,
uploads, customer-defined prices, quantities, headings and date fields. It also
describes flat, quantity and percentage prices, including discounts. The
[marketplace listing](https://woocommerce.com/products/product-add-ons/) previously
identified 8.8.1 as a candidate. A licensed artifact and independent inventory
approval remain outstanding.

The `@tancommerce/product-add-ons` extension owns its private CMS
configuration, public field projection and server-side selection and price
resolution. TanStack CMS supplies authoring and authorization. Core owns cart,
checkout, tax and order persistence. The current implementation supports
choice, checkbox, text, date, quantity, customer price and heading fields and rejects invalid, duplicate, hidden or
missing required selections. Prices use safe integer arithmetic, with percentage
rounding once per merchandise line. Currency mismatches and negative totals
fail closed.

Core now persists validated selections, reprices them for checkout, and uses
the adjusted line subtotal for coupons, tax, refunds and sales reporting.
Saved-cart restoration reprices selections. The starter can display selection fields and adjusted
totals when explicitly enabled. Group changes invalidate quotes. Other hosts
provide their own selection form. Configured marketplace, point-of-sale and UCP handoffs are unsupported
and reject the operation.

Uploads, image choices, title and description presentation, imports and
extension-specific edge cases remain open. Order administration presentation and provider-backed refund verification
also remain open.
The percentage basis and rounding are TanCommerce contracts pending executable
reference comparison. No extension parity claim is supported yet.

The [rule tests](../../packages/product-add-ons/tests/rules.test.ts) and
[CMS integration test](../../packages/core/tests/product-add-ons.test.ts) cover
targeting, price modes, invalid input, private configuration and public visibility.
The CMS integration test also exercises cart pricing, saved-cart restoration,
quote invalidation and checkout confirmation. The [starter test](../../packages/starter/tests/product-add-ons.test.tsx) covers field rendering, form parsing, and server rejection of forged selections. It supports PGlite and PostgreSQL
through `TANCOMMERCE_TEST_POSTGRES_URL`.

Date and heading behavior follows the [official field descriptions](https://woocommerce.com/document/product-add-ons/#add-on-types).
The server validates calendar dates and configured bounds and applies any
configured price. Headings cannot be submitted as selections. Date bounds are
a TanCommerce contract pending licensed reference comparison.

Quantity fields validate whole-number selections against merchant bounds. Their
price modes use the purchased product quantity. The exact quantity pricing
interaction remains subject to licensed reference comparison.

Customer-defined prices are bounded contributions in the product currency.
The server validates decimal precision and merchant-configured minor-unit
limits before adding the contribution once per line. Currency mismatches and
out-of-range values are rejected. The [official field guide](https://woocommerce.com/document/product-add-ons/#customer-defined-price)
describes the feature, while exact rounding and edge cases await licensed
reference verification.

Choice and checkbox defaults are validated against visible merchant options.
The starter supports dropdown and radio choices and preselects configured
defaults. The server still requires submitted selections for required fields
and never adds a default charge for an omitted optional field. Image choices
remain unsupported. See the official [choice and checkbox guide](https://woocommerce.com/document/product-add-ons/#multiple-choice).

Text fields support single-line and multiline input, placeholders, length limits
and server-validated letter, number, alphanumeric and email restrictions.
Letter and number restrictions use Unicode character categories. These precise
validation rules remain subject to licensed reference comparison. See the
[official text field guide](https://woocommerce.com/document/product-add-ons/#short-text).
