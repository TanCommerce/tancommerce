# POS catalog feed

The [11.3.2 Product Feed framework](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/src/Internal/ProductFeed/README.md)
and [POS integration](https://github.com/woocommerce/woocommerce/tree/11.3.2/plugins/woocommerce/src/Internal/ProductFeed/Integrations/POSCatalog)
separate product mapping from delivery. TanCommerce exposes a bounded,
authenticated POS snapshot for a host to consume.

With single-store POS configured, `tancommerceGetPosCatalogFeed` accepts
`destination: "pos"` and an optional SHA-256 `knownVersion`. A changed snapshot
returns versioned rows containing published, POS-visible eligible products and
variants. An unchanged snapshot returns its version without rows. Unknown
destinations, unauthorized sessions and catalogs above the supported scan
limit fail explicitly. Versions reflect the mapped data, including current
price and stock availability.

The host owns transport, scheduling and storage. The snapshot is generated
from current catalog reads and is not a transactional export of concurrent
edits. A cached feed never authorizes a sale. Sale-time pricing, visibility and
stock checks still apply. There is no external provider upload or background
delivery queue in this slice.

When a host supplies `authorizeStaff`, the `catalog_feed` action is required
separately from catalog search. Run
`vp test --maxWorkers=2 packages/core/tests/pos-feed.test.ts` to verify
authorization, unsupported destinations, hidden product exclusion and version
changes. Host delivery, scheduling and released-consumer verification remain
open for INT-18.
