# Catalog attribute counts

CAT-027 adds a public `readCatalogAttributeCounts` API in `tancommerce/catalog`. The reference is [WooCommerce 11.4.1 FilterData::get_attribute_counts](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/src/Internal/ProductFilters/FilterData.php). WooCommerce counts distinct product IDs for a taxonomy against the supplied query. TanCommerce counts each public product once per published global value, before pagination.

The API accepts the catalog search, category, tag, attribute and browse filters. For each attribute, counts retain the other selected attributes and omit that attribute's own selection. Values within an attribute are ORed. Zero-count published values remain in the response. Unknown or unpublished selected values return no facets. The same selection limit and filter validation as the catalog apply.

The core PGlite test covers multiple selections, repeated values, search, unpublished products and terms, invalid filters, and the public CMS field boundary. The implementation reads the public catalog in memory. It has no dedicated database aggregation or measured large-catalog performance guarantee. The starter collections page displays counts for each independent collection. A seeded local SSR check returned one matching product for one collection and zero for the other. Older cores retain the uncounted filters. Independent host verification and published release evidence remain required.

## Packed consumer check

A local consumer outside the workspace installed tarballs packed from the
built `tancommerce`, `@tanstack/cms-core` and `@tanstack/cms-store-postgres`
packages. The consumer imported only their package exports, created an isolated
PGlite store and verified a published product count. This checks local packed
artifacts. Registry releases and external hosts remain unverified.

To repeat, build the workspace and pack those three packages with
`pnpm pack --pack-destination <temporary-directory>`. In a separate temporary
npm project install the three tarballs with `@electric-sql/pglite`, `pg`,
`react@19` and `react-dom@19` using `npm install --legacy-peer-deps --ignore-scripts`.
Copy [the consumer check](../../scripts/woocommerce-parity/verify-packed-catalog-facets.mjs)
into that project and run it with Node.
