# WooCommerce 11.4.1 remaining source census

The [PHP census](./woo-11-4-1-source-census.md) covers changed PHP files under
`src/` and `includes/`. The [other source census](./woo-11-4-1-other-source-census.csv)
covers every other changed blob in the WooCommerce plugin tree between
[11.3.2](https://github.com/woocommerce/woocommerce/tree/11.3.2/plugins/woocommerce)
and [11.4.1](https://github.com/woocommerce/woocommerce/tree/11.4.1/plugins/woocommerce).
The trees were fetched on 2026-12-26 without truncation.

| Classification                                       | Changed paths |
| ---------------------------------------------------- | ------------- |
| Runtime, including templates, client code and assets | 375           |
| Tests and examples                                   | 908           |
| Documentation                                        | 43            |
| Build or configuration                               | 24            |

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
