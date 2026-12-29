# M14 quantity rule inheritance and exclusions

The [WooCommerce Min/Max Quantities guide](https://woocommerce.com/document/minmax-quantities/)
was reviewed on 2026-12-29. Its [marketplace listing](https://woocommerce.com/products/minmax-quantities/)
and licensed artifact still require independent version approval. This is a
comparison with documented behavior, not an executable extension comparison.

The extension resolves each omitted variation limit from its product when
variation quantities are not combined. Category minimum and maximum limits
apply to each item without an overriding product or variation field. For
multiple categories, the lowest minimum, highest maximum and lowest purchase
multiple are selected independently. Category purchase multiples also check
the combined eligible cart quantity. Equal category limits use the category ID
to choose a stable result. Product rules can exclude all category rules and
product or variation rules can exclude category multiples or order limits.
When every item is excluded, order quantity and value limits are skipped.
Product and variation limits still apply.

The CMS operation exposes effective limits for public products. Checkout
re-evaluates current server-owned rules and category assignments. Tests cover
partial variation overrides, overlapping categories, exclusions, mixed carts
and all-excluded carts in
[rule tests](../../packages/core/tests/min-max-quantity.test.ts) and
[CMS integration tests](../../packages/core/tests/min-max-integration.test.ts).

Order-value tax basis remains a gap. The guide describes tax-inclusive product
values by default, while the current TanCommerce order-value rule uses
pre-tax merchandise values. See [order-value limits](./m14-order-value-limits.md).
Licensed reference execution, other extension settings and released-consumer
verification remain open.
