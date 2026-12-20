# M14 order merchandise-value limits evidence

## Reference and scope

The WooCommerce core comparison remains 11.3.2 at tag commit
`aada54f1a9169e352e1bb32be99a5949dbafe6d7`. On 2026-12-20, the official
[Min/Max Quantities marketplace listing](https://woocommerce.com/products/minmax-quantities/)
reported extension version 5.4.0, and the current
[Min/Max Quantities documentation](https://woocommerce.com/document/minmax-quantities/)
described product, variation, category, order quantity, order value, product
exclusion, product-rule import/export, REST API, and cart/checkout-block
behavior. The documentation says order-value limits use the store base currency.

The official pages do not specify whether order value includes discounts, tax,
shipping, or fees, and no licensed 5.4.0 release artifact or runnable WooCommerce
reference was available for this increment. Version 5.4.0 is a current candidate,
not a frozen extension baseline. The extension inventory and independent version
approval remain open.

This change adds a bounded order merchandise-value rule to the existing
`@tancommerce/min-max-quantity` extension. `tancommerce` supplies current
server-priced cart items and the validation contract. The extension owns its
settings, public constraint operation, and rule evaluation. TanStack CMS supplies
the native collection, operation, and admin editing surfaces. No new package or
upstream CMS change is required.

## Implemented behavior

- Staff may configure `minOrderValue`, `maxOrderValue`, and
  `orderValueCurrency` on the extension's existing singleton rule set. Amounts
  are non-negative safe integers in minor units. Zero disables a bound. Enabled
  value limits require a three-letter uppercase currency, and a minimum above a
  nonzero maximum is rejected.
- TanCommerce derives each included line's amount from the current catalog
  `unitAmount` and quantity. Product rules with `excludeFromOrderRules` remove
  that product's merchandise value from the order-value calculation. Its
  product and variant quantity constraints still apply.
- The defined TanCommerce basis is merchandise value before coupon discounts,
  tax, shipping, and fees. A configured currency mismatch or an unsafe aggregate
  fails closed. No client amount, currency conversion, or provider total is
  trusted.
- The minimum is enforced at checkout. The maximum is enforced when cart
  changes are reviewed and at checkout. Rule changes are part of the validation
  version, so a prior quote cannot confirm against changed limits.
- The public `tancommerceGetOrderQuantityRule` operation returns public order
  quantity and merchandise-value limits. The CMS collection remains private.

## Acceptance evidence

| Scenario                                                                                                                            | Expected outcome                                                                                                                            |
| ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| A $10 USD catalog item is ordered twice and an excluded $100 gift-wrap item is also in the cart, with a $15 minimum and $20 maximum | The value is exactly $20 and passes. Gift wrap is omitted from order value while its own product and variant quantity limits remain active. |
| Eligible merchandise is below the minimum                                                                                           | Cart review may continue, but checkout quote creation returns `MIN_ORDER_VALUE` with the configured limit and currency.                     |
| A cart update would place eligible merchandise above the maximum                                                                    | The update fails with `MAX_ORDER_VALUE`. No payment or order write occurs.                                                                  |
| A client submits an amount or currency alongside a cart quantity                                                                    | The request is rejected or the untrusted fields are ignored. Value uses only current server catalog amounts.                                |
| The cart currency differs from the configured order-value currency                                                                  | Validation returns `ORDER_VALUE_UNAVAILABLE` and does not convert or compare unlike currencies.                                             |
| The configured value currency is missing, invalid, or bounds are reversed                                                           | Rule loading fails closed with an invalid-configuration error.                                                                              |
| The eligible sum exceeds JavaScript's safe integer range or an item amount is malformed                                             | Validation returns `ORDER_VALUE_UNAVAILABLE`; no partial value decision is accepted.                                                        |
| A reviewed cart's value limit changes before confirmation                                                                           | The validation version changes and checkout must be reviewed again.                                                                         |
| An anonymous shopper lists the rule collection                                                                                      | CMS access returns no private rule records. The shopper-facing operation returns only configured constraints.                               |

Local coverage is in `packages/core/tests/min-max-quantity.test.ts` and
`packages/core/tests/min-max-integration.test.ts`. The integration uses the
CMS API with PGlite. It proves TanCommerce behavior in that host, not the
WooCommerce extension's executable behavior.

## Evidence state

| Stage                  | State                                           | Evidence                                                                                                                                                                                                                                                                                                                                                        |
| ---------------------- | ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Specified              | Complete for this bounded TanCommerce increment | This contract and the official references above. WooCommerce order-value calculation semantics remain unresolved.                                                                                                                                                                                                                                               |
| Implemented            | Complete for this increment, pending review     | Extension definition, server validator, public constraint operation, tests, README, and changeset.                                                                                                                                                                                                                                                              |
| Locally verified       | Passed for changed behavior                     | Focused min/max evaluator and PGlite integration tests passed (15 passed, 7 skipped). Package checks, builds, hygiene, docs links, declaration scan, and publint passed. The full `vp run ready` run hit one starter test's default 5-second timeout under suite load. That test passed alone, and the full starter suite passed with a 30-second test timeout. |
| Provider/host verified | Not established                                 | No external host or payment-provider behavior is required or claimed. The local PGlite fixture does not verify another host's price or currency policy.                                                                                                                                                                                                         |
| Merged                 | Not established                                 | No pull request has been opened or merged for this increment.                                                                                                                                                                                                                                                                                                   |
| Released               | Not established                                 | No package publication or clean-install artifact verification has occurred.                                                                                                                                                                                                                                                                                     |

## Known gaps blocking Min/Max Quantities parity

- The pre-discount, pre-tax merchandise basis is an explicit TanCommerce
  contract. The current official documentation does not establish that this
  matches WooCommerce 5.4.0. Do not count MM-03 as closed.
- No executable WooCommerce 5.4.0 reference or artifact digest has been checked.
  Extension version freeze and independent approval remain pending.
- Product-rule CSV import/export, shopper-facing rule display across all
  storefront, cart, and checkout surfaces, complete rule precedence, and
  interaction with bundles and subscriptions remain open.
- Value amounts are entered in minor units. The current host must configure a
  single matching order-value currency. Foreign-currency carts fail closed.
- This increment does not establish complete Min/Max Quantities parity or close
  M14, M08 WooCommerce core parity, or any extension parity claim gate.
