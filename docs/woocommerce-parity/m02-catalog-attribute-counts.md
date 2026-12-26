# Catalog attribute counts

CAT-027 adds a public `readCatalogAttributeCounts` API in `tancommerce/catalog`. The reference is [WooCommerce 11.4.1 FilterData::get_attribute_counts](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/src/Internal/ProductFilters/FilterData.php). WooCommerce counts distinct product IDs for a taxonomy against the supplied query. TanCommerce counts each public product once per published global value, before pagination.

The API accepts the catalog search, category, tag, attribute and browse filters. For each attribute, counts retain the other selected attributes and omit that attribute's own selection. Values within an attribute are ORed. Zero-count published values remain in the response. Unknown or unpublished selected values return no facets. The same selection limit and filter validation as the catalog apply.

The core PGlite test covers multiple selections, repeated values, search, unpublished products and terms, invalid filters, and the public CMS field boundary. The implementation reads the public catalog in memory. It has no dedicated database aggregation or measured large-catalog performance guarantee. Starter controls and independent host verification remain outside this increment. Published release evidence is still required.
