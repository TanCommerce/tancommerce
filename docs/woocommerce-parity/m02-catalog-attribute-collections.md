# Catalog attribute filters and collections

CAT-027 compares WooCommerce 11.4.1 Product Collection filters. The [versioned delta](./core-11-4-1-delta.md) records the reference.

CMS staff can maintain published global attributes and their values and assign values to products. The catalog API accepts up to 100 value IDs. Values within one attribute are combined with OR, and different attributes are combined with AND. Filtering occurs before sorting and pagination. Unknown or unpublished values return no products. Private product assignments are not exposed by public CMS reads.

The starter's [collections page](/collections) demonstrates independent search and filter state for two collections. Each form and pagination link preserves the other collection's state. Hosts can use separate browse calls with their own query parameters and presentation.

Local tests cover published visibility, multi-selection, intersection, pagination, staff writes, and independent URL state. The starter page is also checked against a seeded CMS locally. Attribute-specific variation selection, dynamic facet counts and arbitrary host layouts remain outside this slice. Released artifacts and independent host verification remain open.
