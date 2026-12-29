# M14 order merchandise-value limits evidence

This initial increment used pre-tax catalog values. The current tax-inclusive
integration and its remaining limitations are documented in
[Min/Max order-value tax basis](./m14-minmax-tax-basis.md).

## Reference and scope

The approved WooCommerce core comparison recorded in the parity inventory is
11.3.2 at tag commit `aada54f1a9169e352e1bb32be99a5949dbafe6d7`. The official
[WooCommerce release page](https://developer.woocommerce.com/releases/) now lists 11.4.1, released 2026-12-17. The core
baseline therefore needs review before any claim is described as current
WooCommerce parity. On 2026-12-23, the official
[Min/Max Quantities marketplace listing](https://woocommerce.com/products/minmax-quantities/)
reported extension version 5.4.1, and the current
[Min/Max Quantities documentation](https://woocommerce.com/document/minmax-quantities/)
described product, variation, category, order quantity, order value, product
exclusion, product-rule import/export, REST API, and cart/checkout-block
behavior. The documentation says order-value limits use the store base currency.
The marketplace lists WooCommerce 11.3 as the minimum and 11.4 as tested, but
does not provide a versioned executable artifact for this comparison.

The official pages do not specify whether order value includes discounts, tax,
shipping, or fees, and no licensed 5.4.1 release artifact or runnable WooCommerce
reference was available for this increment. Version 5.4.1 is a current candidate,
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

| Stage                  | State                                                  | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ---------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Specified              | Complete for this bounded TanCommerce increment        | This contract and the official references above. WooCommerce order-value calculation semantics remain unresolved.                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Implemented            | Complete for this bounded increment                    | Extension definition, server validator, public constraint operation, tests, README, and changeset merged through [PR #211](https://github.com/TanCommerce/tancommerce/pull/211).                                                                                                                                                                                                                                                                                                                                                     |
| Locally verified       | Passed                                                 | Focused min/max evaluator and PGlite integration tests passed (15 passed, 7 skipped). `vp run ready`, package checks, builds, hygiene, docs links, declaration scan, and publint passed.                                                                                                                                                                                                                                                                                                                                             |
| Provider/host verified | Passed for a source-pinned local CMS host              | On 2026-12-23, a fresh temporary consumer installed the published `tancommerce@0.1.0` and `@tancommerce/min-max-quantity@0.1.0` packages, then supplied CMS `0.1.0` packages built from source revision `41e86d5baadbfb75f15354a5ce45a790b9bb54e6`. Its PGlite host passed eleven selected scenarios documented in [stable package publication evidence](./package-release-2026-12-23.md). This is not verification in an independently deployed or production host.                                                                 |
| Merged                 | Merged                                                 | [PR #211](https://github.com/TanCommerce/tancommerce/pull/211) merged to `origin/main` at `98768b3e6bf423ba72787aa26124569be474deac`. Post-merge main CI, CodeQL, and Actions security checks passed.                                                                                                                                                                                                                                                                                                                                |
| Released               | Published artifact behavior verified in a bounded host | The registry artifact at `@tancommerce/min-max-quantity@0.1.0` passed eleven selected value-rule scenarios when installed alongside the source-pinned CMS peer. A registry-only install still fails because the required `@tanstack/cms-core@0.1.0` peer is not published. This verifies the listed TanCommerce behavior in the test host. It does not establish complete extension parity, production deployment, or all supported host configurations. See [stable package publication evidence](./package-release-2026-12-23.md). |

The reproducible consumer check is `node
scripts/woocommerce-parity/verify-minmax-published-consumer.mjs` after the pinned
CMS packages have been prepared with `vp run cms:prepare`. It creates and
removes an isolated temporary consumer, installs the two published TanCommerce
artifacts from npm, supplies CMS packages built from the recorded source
revision, and runs the scenarios in
`scripts/woocommerce-parity/minmax-published-host-test.mjs`.

## Known gaps blocking Min/Max Quantities parity

- The pre-discount, pre-tax merchandise basis is an explicit TanCommerce
  contract. The current official documentation does not establish that this
  matches WooCommerce 5.4.0. Do not count MM-03 as closed.
- No executable WooCommerce 5.4.0 reference or artifact digest has been checked.
  Extension version freeze and independent approval remain pending.
- Product-rule CSV import/export for simple products is tracked in
  [M14 Min/Max product CSV evidence](./m14-minmax-product-csv.md). Shopper-facing
  rule display across all storefront, cart, and checkout surfaces, complete
  rule precedence, and interaction with bundles and subscriptions remain open.
- Value amounts are entered in minor units. The current host must configure a
  single matching order-value currency. Foreign-currency carts fail closed.
- This increment does not establish complete Min/Max Quantities parity or close
  M14, M08 WooCommerce core parity, or any extension parity claim gate.
