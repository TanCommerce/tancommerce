# M02 global attribute authoring

The [WooCommerce 11.4 developer advisory](https://developer.woocommerce.com/2026/12/01/woocommerce-11-4-pre-release/#attribute-taxonomies-now-registered-in-the-same-request)
describes immediate registration following attribute creation or update.
The [11.4 release notes](https://developer.woocommerce.com/2026/12/17/woocommerce-11-4-release-notes/)
identify 11.4.1 as the stable comparison release. Reviewed 2026-12-28.

TanCommerce uses CMS collections and stable document IDs for global attributes
and values. CMS authoring owns permission checks and publication. Catalog reads
resolve published documents on each call. Updating the name or slug retains
the attribute ID and its existing term and product relationships.

The CMS-backed acceptance test
`packages/core/tests/catalog-attribute-authoring.test.ts` creates and publishes
an attribute and value as staff, assigns it to a product, renames the attribute
and slug, and immediately creates and filters by another value. It also verifies
that public writes are denied and unpublishing removes the attribute from
catalog results. Run it with `vp test tests/catalog-attribute-authoring.test.ts`
from `packages/core`.

This is bounded local evidence for CAT-015. TanCommerce has no WordPress
taxonomy registry or corresponding hooks. Independent host and published
artifact verification remain open, as do host-specific editor and integration
checks. No full parity claim follows from this test.
