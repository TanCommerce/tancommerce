# M16 product measurement migration

The [WooCommerce REST product reference](https://woocommerce.github.io/woocommerce-rest-api-docs/v3.html#product-properties)
and [11.4.1 product REST controller](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/includes/rest-api/Controllers/Version3/class-wc-rest-products-controller.php)
describe weight and the length, width and height fields. The reference was
checked on 2026-12-30. The REST values use the source store's configured units.

Supply the source store's verified units alongside the product snapshot.

```json
{
  "weightUnit": "lbs",
  "dimensionUnit": "in"
}
```

Supported weight units are kg, g, lbs and oz. Supported dimension units are
m, cm, mm, in and yd. Nonempty values require the corresponding unit. Values
must be nonnegative decimal strings with at most six decimal places and a
scaled value within the safe integer range. Unknown dimension fields and
invalid values block conversion. When any product uses a measurement column,
every product must explicitly include that field. Dimensions must include all
three axes. Use empty strings for known empty measurements. This prevents
missing source fields from clearing target values during an update.

The converter emits unit-bearing CSV columns. Staff preview and import use the
target store's configured units. The existing CSV importer rounds conversions
to six decimal places and rejects positive values that would round to zero.
Review the preview and verify measurements in the target store before cutover.

The CMS integration test imports pounds and inches into a store configured
for kilograms and centimeters, checks the stored values, denies a viewer and
reconciles the authenticated export. The local reconciliation compares the
normalized measurement values as well as other mapped product fields. This
does not establish shipping-rate equivalence or production migration.
