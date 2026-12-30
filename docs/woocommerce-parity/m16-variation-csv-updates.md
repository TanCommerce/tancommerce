# Variation price and stock CSV updates

The [WooCommerce product CSV guide](https://woocommerce.com/document/product-csv-importer-exporter/)
is the reference for the column names and SKU matching. The comparison baseline
is WooCommerce 11.4.1. TanCommerce provides a separate staff action on the
product CSV screen and the `tancommerceUpdateVariationCsv` CMS operation.

Supply `SKU`, `Parent` and at least one of `Regular price`, `Sale price` or
`Stock`. An optional `Type` column must contain `variation`. Parent identifies
the parent by SKU. Prices use the variation's existing currency and its decimal
scale. An empty sale price clears an unscheduled sale. Stock is a whole number
and requires variation-level tracking. Other columns are rejected. Exported
files must be reduced to these columns before using this action.

Preview resolves unique, published records and checks the parent relationship.
Apply requires the preview token and staff publish access. The token binds the
file and parent and variation revisions. Collection locks and atomic writable
storage are required. Changed revisions require another preview. The action
updates existing active variations only and does not change attributes, currency,
stock policy, sale dates or parent relationships.

| Scenario                                                         | Local evidence                                                                      |
| ---------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Update two variations                                            | CMS integration verifies prices and stock, and a repeat preview reports no changes. |
| Change a parent after preview                                    | Apply returns a conflict.                                                           |
| Wrong parent, duplicate SKU, shared stock or scheduled sale edit | The request is rejected.                                                            |
| Invalid price or sale at or above regular price                  | Validation rejects the file before writes.                                          |
| Viewer attempts update                                           | Access is denied.                                                                   |
| Staff reviews and confirms                                       | Starter UI test checks explicit confirmation and token submission.                  |

The operation accepts at most 500 rows and 1 MiB, with a 5,000-document scan
limit per collection. It does not create variations or implement the full
WooCommerce importer. Independent host and released-consumer verification
remain open.
