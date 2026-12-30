# Product tax assignment host evidence

The [WooCommerce tax settings guide](https://woocommerce.com/document/setting-up-taxes-in-woocommerce/)
describes additional tax classes and product assignment. This check covers the
TAX-05 assignment path in a local CMS/PGlite host.

Staff saves and publishes a product with the reduced class through the CMS
write API. The checkout quote changes from 2,000 to 500 minor units of tax on a
10,000-unit product. Setting the product to non-taxable removes the tax.
Anonymous writes are denied and public product reads omit the private tax
fields. Assigning an unknown class blocks the quote with a conflict.

Run the built host check after building the workspace.

```sh
pnpm --dir packages/starter run product-tax:verify-host
```

The [host check](../../packages/starter/scripts/verify-product-tax-assignment-host.mjs)
runs in starter CI. On 2026-12-30, it also passed in an isolated npm consumer
using registry-installed `tancommerce@0.15.0` and source-packed CMS packages
from revision `41e86d5baadbfb75f15354a5ce45a790b9bb54e6`. The
[published consumer check](../../scripts/woocommerce-parity/verify-product-tax-published-consumer.mjs)
records CMS archive hashes and removes its temporary directory.

This verifies the listed local host and published core artifact. It leaves
independently deployed host behavior, other tax configurations and full
WooCommerce tax parity open.
