# WooCommerce 11.4.1 remaining source census

The [PHP census](./woo-11-4-1-source-census.md) covers changed PHP files under
`src/` and `includes/`. The [other source census](./woo-11-4-1-other-source-census.csv)
covers every other changed blob in the WooCommerce plugin tree between
[11.3.2](https://github.com/woocommerce/woocommerce/tree/11.3.2/plugins/woocommerce)
and [11.4.1](https://github.com/woocommerce/woocommerce/tree/11.4.1/plugins/woocommerce).
The trees were fetched on 2026-12-26 without truncation.

The separate shared package [`packages/js/date/src/index.ts`](https://github.com/woocommerce/woocommerce/blob/1a45846da638c3de37a684554d5331a704df73e1/packages/js/date/src/index.ts)
is outside the plugin-tree path scope. Its 11.3.2-to-11.4.1 source delta and
REP-02 mapping are recorded in the [shared date package review](./woo-11-4-1-shared-package-diff-review.md).

| Classification                               | Changed paths |
| -------------------------------------------- | ------------- |
| Runtime, including templates and client code | 374           |
| Reference assets                             | 1             |
| Tests and examples                           | 908           |
| Documentation                                | 43            |
| Build or configuration                       | 24            |

These classifications and candidate IDs are discovery hints. Runtime paths
require semantic review of behavior, callers and tests. Build and configuration
changes need dependency and distribution review. Test and documentation changes
provide context and may reveal missing capabilities. The inventory does not
establish parity or imply that WordPress UI and build architecture belong in
TanCommerce.

Reproduce the inventory with

```sh
python3 scripts/reference/woocommerce-11-4-1-runtime-census.py
```

The script also accepts `--base-tree` and `--target-tree` for saved recursive
Git tree arrays and `--summary` for counts. The PHP census's GitHub helper rejects
truncated trees. Both inventories cover changed files only. Unchanged callers,
external dependencies, generated distribution behavior and extension artifacts
still require independent review.

The [checkout client diff review](./woo-11-4-1-checkout-client-diff-review.csv)
records first-pass reviews of 23 hash-verified tagged files. Form validation,
payment selection, shipping holds, coupon errors, accessible controls and
templates need caller and host acceptance review. WordPress block and template
architecture is not a proposed TanCommerce dependency.

The [runtime client diff review](./woo-11-4-1-runtime-client-diff-review.csv)
adds first-pass mappings for cart mutation reconciliation, product filters,
administration, account and notification presentation. These mappings record
candidate ownership and caller checks still needed. They do not establish
host behavior. Remaining runtime entries retain their semantic-review status.

The [admin client diff review](./woo-11-4-1-admin-client-diff-review.csv)
covers settings, reporting, onboarding, fulfillment imports and readiness
screens. WordPress-specific screens and services require host integration
decisions. The candidate mappings do not establish merchant or provider
verification.

The [storefront client diff review](./woo-11-4-1-storefront-client-diff-review.csv)
covers block configuration, catalog filters, checkout synchronization, account
and notification templates. The remaining image is a reference asset and has
no proposed runtime ownership. Caller and host checks remain open for mapped
paths.

To check first-pass runtime mapping coverage, run
`python3 scripts/reference/woocommerce-11-4-1-runtime-census.py --require-runtime-review --summary`.
This gate checks mapping presence and uniqueness. It does not verify caller
behavior, host integration, or parity.
