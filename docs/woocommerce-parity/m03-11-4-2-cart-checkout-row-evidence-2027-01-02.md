# M03 cart, checkout and inventory row evidence against WooCommerce 11.4.2

Checked 2027-01-02 against tagged WooCommerce 11.4.2 source and TanCommerce
tests on `origin/main` at `be518b73102ea7207f3b9bf53bfdec4caeae39e4`. These
results establish bounded repository-local evidence for the six rows below.
They do not close M03, replace the existing checkout reliability work, or
establish host, provider or released-package parity.

## Row results

| Row                                                  | Local evidence                                                                                                                                                                                                                                                                                                                          | Remaining parity gaps                                                                                                                                                                                                                                      |
| ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CAT-007 inventory settings                           | Stock-hold, stock-visibility, inventory-editor, backorder-email and notification tests exercise stock policy, thresholds, backorder behavior and shopper/merchant notices.                                                                                                                                                              | Parent-managed shared stock, zero-minute holds, all WooCommerce threshold/recipient precedence, broader stock-status behavior, representative-host behavior and released artifacts remain open.                                                            |
| CAT-010 add to cart and quantity validation          | `cart.test.ts`, inventory tests and checkout validation tests cover current product/variation eligibility, server-side line validation, stock and quantity rules, and rejection of invalid cart input.                                                                                                                                  | Full WooCommerce product type and variation combinations, host-specific identity and storefront behavior, and installed-release evidence remain open.                                                                                                      |
| CAT-011 cart totals                                  | Cart and checkout payment tests verify server-derived totals, recalculation against current catalog state, mixed-currency rejection and stale confirmation behavior.                                                                                                                                                                    | Full tax, shipping, coupon, fee and provider combinations are tracked in their respective rows. Representative-host and released-consumer checkout behavior remain unverified.                                                                             |
| CAT-012 checkout and registration                    | `guest-checkout-settings.test.ts`, `checkout-existing-host.test.ts` and transport tests exercise configured guest policy, host-resolved shopper identity and access denial.                                                                                                                                                             | TanCommerce delegates shopper accounts and registration to the host. No common registration UI or independent host identity integration is established. WooCommerce registration and account behavior is not claimed.                                      |
| CAT-022 cart item identity and mutation              | Cart tests cover adding, updating, removing and restoring items, distinct variation/configuration identity, shopper ownership and rejection of client-submitted price data.                                                                                                                                                             | Broader host session/token transports, advanced product-option combinations and released-consumer behavior remain open.                                                                                                                                    |
| CAT-023 checkout field validation and order creation | Checkout operation-contract and payment tests cover required server validation, failed persistence/provider start, retry behavior, cancellation and paid settlement. `m14-woo-11-4-2-checkout-evidence-audit-2027-01-01.md` remains authoritative for the WooCommerce 11.4.2 checkout delta and existing checkout reliability evidence. | Existing-unpaid-order payment is tracked separately as PAY-21. Coupon use on unpaid-order edits, other provider/host combinations, representative-host behavior and released artifacts remain open. This work creates no competing checkout specification. |

The focused commands were run from `packages/core`:

```sh
vp test --maxWorkers=2 tests/cart.test.ts tests/checkout-payment.test.ts tests/checkout-existing-host.test.ts tests/checkout-transport-parity.test.ts tests/checkout-storage-configuration.test.ts tests/stock-hold-checkout.test.ts tests/checkout-recovery.test.ts tests/checkout-cancellation.test.ts tests/guest-checkout-settings.test.ts
# 9 files passed, 143 tests passed, 3 skipped, no type errors

vp test --maxWorkers=2 tests/catalog-stock-visibility.test.ts tests/customer-backorder-email.test.ts tests/product-inventory-editor.test.ts tests/shared-variation-stock.test.ts tests/stock-hold-checkout.test.ts tests/stock-hold-settings.test.ts tests/stock-notification.test.ts
# 7 files passed, 38 tests passed, no type errors

vp test --maxWorkers=2 tests/checkout-operation-contract.test.ts
# 1 file passed, 1 test passed, no type errors
```

The tests use local CMS/PGlite fixtures. They do not verify an independently
deployed TanStack CMS host or a released npm artifact. Payment tests with local
provider fixtures are not provider sandbox proof.

## Tagged WooCommerce sources

- [WooCommerce 11.4.2 product model and stock behavior](https://github.com/woocommerce/woocommerce/blob/11.4.2/plugins/woocommerce/includes/abstracts/abstract-wc-product.php)
- [WooCommerce 11.4.2 cart](https://github.com/woocommerce/woocommerce/blob/11.4.2/plugins/woocommerce/includes/class-wc-cart.php)
- [WooCommerce 11.4.2 classic checkout](https://github.com/woocommerce/woocommerce/blob/11.4.2/plugins/woocommerce/includes/class-wc-checkout.php)
- [WooCommerce 11.4.2 Store API checkout route](https://github.com/woocommerce/woocommerce/blob/11.4.2/plugins/woocommerce/src/StoreApi/Routes/V1/Checkout.php)
- [WooCommerce 11.4.2 checkout payment recovery](https://github.com/woocommerce/woocommerce/blob/11.4.2/plugins/woocommerce/src/Internal/Checkout/PaymentRecovery.php)
- [TanCommerce 11.4.2 checkout-delta audit](./m14-woo-11-4-2-checkout-evidence-audit-2027-01-01.md)
