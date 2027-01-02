# M02 catalog storefront evidence

## Reference and evidence boundary

This assessment is against WooCommerce **11.4.2**, using the official release
tag `be97282db145812d98dc439275117fd295b496bc`. The source checks and local
tests were run on 2027-01-02 against TanCommerce `origin/main` at
`8d64b881631397a8bbd78e8f8dd77c152ba7c55e`.

The result is bounded local evidence for individual source rows. It does not
claim M02 completion, WooCommerce parity, deployed host behavior, package
release behavior, or extension compatibility.

## Executed verification

The following command passed with five files and 28 tests:

```sh
vp test run \
  packages/core/tests/catalog-integrity.test.ts \
  packages/core/tests/catalog-variation-selection.test.ts \
  packages/core/tests/catalog-visibility.test.ts \
  packages/core/tests/catalog-browse.test.ts \
  packages/core/tests/catalog-page-size-ops.test.ts
```

The tests use local TanStack CMS storage fixtures. They are not a browser run
against a production host or a WooCommerce installation.

The additional `packages/core/tests/checkout-payment.test.ts` run passed 64
tests with three skipped. It exercises local checkout, inventory reservation,
payment and order fixtures.

## Per-row observations

| Row     | Local result                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Remaining gaps                                                                                                                                                                                                         |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CAT-001 | Published catalog fixtures appear in browse results while unpublished products are excluded. The checkout test derives the Stripe line amount from the accepted server quote, ignores forged client-supplied amount and currency fields, and persists confirmed order lines on settlement.                                                                                                                                                                                                                                                                               | The fixture is a bounded simple-variant path. Product editor behavior, physical shipping configuration, CSV behavior, a hosted shopper flow, and released-consumer evidence remain open.                               |
| CAT-002 | Grouped catalog tests preserve ordered child relationships, project only published simple children, hide relationship IDs from public reads, prevent deleting referenced children, reject duplicate and self references, and leave an empty group visible without making it purchasable. CSV tests cover forward references, stable SKUs, and atomic rejection of missing, duplicate, recursive, or non-simple children. Selected cart tests verify grouped child adds are atomic, respect current quantities, reject stale or invalid membership, and remain removable. | Merchant-facing group editing, full host storefront behavior, all WooCommerce grouping and stock combinations, and released-consumer evidence remain open.                                                             |
| CAT-003 | External-product tests cover staff-only authoring, required safe absolute destination, HTTPS and valid HTTP destinations, rejection of script URLs, draft destination privacy, public projection without a local variant, and optional paired display-price behavior. CSV tests cover stable-SKU import/export and reject unsafe destinations and stock before writes.                                                                                                                                                                                                   | No browser click-through to the external merchant was exercised. External destination redirects, external merchant fulfillment, cross-origin policy, and released-consumer evidence remain open.                       |
| CAT-005 | Local tests verify valid assigned default variations, fail-closed stale defaults, ordered variation media on published product detail, exact and wildcard selection rules, and variable-product CSV export for default, fixed, and wildcard variations. The four-file run passed nine tests.                                                                                                                                                                                                                                                                             | Host editor behavior for variation SKU, price, image and inventory changes, hosted shopper behavior, imports outside the covered CSV fixtures, and released-consumer evidence remain open.                             |
| CAT-004 | Exact attribute selections resolve only when they match one published, active variation on a published variable product. Missing, extra, duplicate, hidden, unpublished, foreign-product and ambiguous selections fail closed. Wildcard variations retain a selection requirement, and cart, quote and order fixtures preserve the selected terms.                                                                                                                                                                                                                       | The tests do not establish all WooCommerce variation matching precedence, variation editing behavior in a host admin, REST compatibility, or published-consumer behavior.                                              |
| CAT-014 | Public catalog listing omits unpublished products. Direct lookup permits a published direct-link-only product but returns no draft or missing product. Public writes cannot set hidden visibility, and staff configuration validates supported modes.                                                                                                                                                                                                                                                                                                                    | Password-protected visibility and authenticated shopper access behavior are not covered here. Host routing and released package behavior remain unverified.                                                            |
| CAT-015 | Local tests verify attribute and tag authoring, published-only product filtering, matching any selected value per attribute and all attributes, deterministic public tags, and tag/category/search intersections before ordering and pagination. Unpublished tag IDs remain private, anonymous writes are denied, and the four-file run passed 20 tests.                                                                                                                                                                                                                 | Complete product attribute/category administration, all term editing and deletion outcomes, browser filter controls, and released-consumer evidence remain open.                                                       |
| CAT-016 | Search, category filtering, deterministic title sorting, pagination after filtering, invalid page and ordering rejection, product-date ordering, currency-aware price ordering, ratings, stock and taxonomy filters have local fixtures.                                                                                                                                                                                                                                                                                                                                 | No browser storefront, host cache or concurrent catalog mutation was exercised. WooCommerce-specific block and REST surfaces remain unverified.                                                                        |
| CAT-028 | The private catalog page-size setting reads its default, allows staff updates, applies the saved default after filtering, preserves explicit query sizes, denies non-staff writes and rejects invalid input.                                                                                                                                                                                                                                                                                                                                                             | A hosted admin and storefront session, persistence across a released installation, and version-matched WooCommerce UI behavior remain unverified.                                                                      |
| CAT-017 | Checkout fixtures verify that concurrent last-unit confirmations do not both complete, a held payment prevents a competing confirmation, definitive failure releases its hold, and settlement applies inventory effects once. The 2027-01-02 checkout run passed 64 tests with three skipped.                                                                                                                                                                                                                                                                            | Zero-minute holds, all managed-backorder configurations and ancestry, scheduler behavior, hosted PostgreSQL concurrency, merchant/customer email, and released-consumer evidence are not established by this test run. |

## Sources

- [WooCommerce 11.4.2 variable product source](https://github.com/woocommerce/woocommerce/blob/11.4.2/plugins/woocommerce/includes/class-wc-product-variable.php)
- [WooCommerce 11.4.2 variation source](https://github.com/woocommerce/woocommerce/blob/11.4.2/plugins/woocommerce/includes/class-wc-product-variation.php)
- [WooCommerce 11.4.2 simple product source](https://github.com/woocommerce/woocommerce/blob/11.4.2/plugins/woocommerce/includes/class-wc-product-simple.php)
- [WooCommerce 11.4.2 grouped product source](https://github.com/woocommerce/woocommerce/blob/11.4.2/plugins/woocommerce/includes/class-wc-product-grouped.php)
- [WooCommerce 11.4.2 external product source](https://github.com/woocommerce/woocommerce/blob/11.4.2/plugins/woocommerce/includes/class-wc-product-external.php)
- [WooCommerce 11.4.2 product CSV exporter](https://github.com/woocommerce/woocommerce/blob/11.4.2/plugins/woocommerce/includes/export/class-wc-product-csv-exporter.php)
- [WooCommerce 11.4.2 stock functions](https://github.com/woocommerce/woocommerce/blob/11.4.2/plugins/woocommerce/includes/wc-stock-functions.php)
- [WooCommerce 11.4.2 product query](https://github.com/woocommerce/woocommerce/blob/11.4.2/plugins/woocommerce/includes/class-wc-product-query.php)
- [WooCommerce 11.4.2 product data store](https://github.com/woocommerce/woocommerce/blob/11.4.2/plugins/woocommerce/includes/data-stores/class-wc-product-data-store-cpt.php)
- [WooCommerce product visibility documentation](https://woocommerce.com/document/managing-products/product-editor-settings/)
- [WooCommerce catalog customization documentation](https://woocommerce.com/document/woocommerce-store-editors/customizing-shop-page-catalog/)
- [WooCommerce 11.4 release notes](https://developer.woocommerce.com/2026/12/17/woocommerce-11-4-release-notes/)

Only the rows listed above have new bounded evidence from this run. The
remaining inventory rows stay unassessed until their own acceptance criteria
have matching evidence.
