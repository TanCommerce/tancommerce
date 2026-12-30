# M16 variable product measurements and shipping classes

The [WooCommerce 11.4.1 variation REST controller](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/includes/rest-api/Controllers/Version3/class-wc-rest-product-variations-controller.php)
exposes weight and dimensions in the source store's configured units.
The variable catalog planner accepts the same `weightUnit` and
`dimensionUnit` fields as the [simple-product migration](./m16-product-measurements.md).

When any parent or variation supplies weight or dimensions, provide the
corresponding fields on every row. Dimensions require length, width and height.
Use empty strings for known blank values. Blank variation measurements retain
the native inheritance behavior. The CSV planner accepts unit-bearing Weight,
Length, Width and Height columns and rejects mixed or incomplete dimension units.

The staff operation converts values to the target store's configured units
using the product CSV conversion rules. Values that cannot be represented at
the supported precision block the import. The operation verifies stored values
on retry. For reconciliation supply `targets.measurementUnits` with the
independently observed target `weight` and `dimension` units. Missing units
for populated measurements block reconciliation.

The local CMS test checks converted parent and variation values, authorization,
and changed retries. Verify destination shipping calculations and actual store
settings separately before cutover.

## Shipping classes

The same variable import accepts reviewed `shippingClassMappings` with
`sourceId`, `sourceSlug`, `targetId` and `targetName`. The target class
must already be published with the reviewed name. A blank source class
preserves native variation inheritance. The CSV Shipping class column must
contain the exact source slug or be blank.

For reconciliation supply authorized `targets.shippingClasses` observations
with `id`, `name` and `published`. Verify shipping rates and the target
store's shipping configuration separately.
