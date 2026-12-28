# Catalog attribute filters and collections

CAT-027 compares WooCommerce 11.4.1 Product Collection filters. The [versioned delta](./core-11-4-1-delta.md) records the reference.

CMS staff can maintain published global attributes and their values and assign values to products. The catalog API accepts up to 100 value IDs. Values within one attribute are combined with OR, and different attributes are combined with AND. Filtering occurs before sorting and pagination. Unknown or unpublished values return no products. Private product assignments are not exposed by public CMS reads.

The starter's [collections page](/collections) provides independent search, category, tag, attribute and stock controls for two collections. Each form and pagination link preserves the other collection's state. Applying filters resets only the edited collection's page. Unknown selections remain visible and removable. Attribute counts exclude the selected attribute's own values while respecting other filters. Hosts can use separate browse calls with their own query parameters and presentation.

Local tests cover published visibility, multi-selection, intersection, pagination, staff writes, and independent URL state. The starter form test covers legacy selections, unknown values and independent URL round trips. Run `pnpm --dir packages/starter catalog-collections:verify-host` after building to verify independent stock and attribute selections and disjunctive counts against a seeded CMS store. The local fixture does not establish independent host or released-artifact verification. Attribute-specific variation selection and arbitrary host layouts remain outside this slice.
