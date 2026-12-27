# M04 dynamic catalog price suffix

The [WooCommerce 11.4.1 product source](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/includes/abstracts/abstract-wc-product.php#L2486-L2501) replaces `{price_including_tax}` and `{price_excluding_tax}` on taxable product prices. The [cart subtotal source](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/includes/class-wc-cart.php#L2470-L2496) uses separate tax labels.

The starter resolves these tokens against each current catalog price using published product tax profiles, the configured base location and the shopper destination. The price suffix is rendered as text using the store currency presentation. Product variants, grouped children and external product prices use their own amounts. Unknown tokens are rejected in settings. Dynamic suffixes are omitted from cart and checkout lines.

The existing literal suffix behavior is unchanged. TanCommerce has no separate global tax-enabled switch in this path. Tax rates and product tax status determine the available amounts. Missing required locations or invalid tax configuration suppress dynamic suffixes. This is bounded local evidence for TAX-08. Other tax display and host acceptance gates remain open.

Run the [settings tests](../../packages/core/tests/tax-settings-ops.test.ts), [catalog tests](../../packages/starter/tests/catalog-external-tax-display.test.ts), [host integration tests](../../packages/starter/tests/checkout-proxy.test.ts) and [currency presentation tests](../../packages/starter/tests/currency-presentation.test.tsx).

## CMS host verification

On 2026-12-28, the [host verifier](../../packages/starter/scripts/verify-tax-suffix-host.mjs) passed against built TanCommerce and a temporary TanStack CMS PGlite store. It saves settings through the CMS HTTP operation, rejects anonymous and invalid writes, detects stale revisions, and calls the starter catalog presentation against published products and rates. The taxable product resolves both amounts and the untaxed product has no dynamic suffix.

Run `vp run --filter tancommerce build` followed by `pnpm --dir packages/starter run tax-suffix:verify-host`. This verifies the local CMS host and starter presentation function. Independent host, browser rendering and released-consumer verification remain open.
