# M13 product sales product-row SKU

## Comparison boundary

The WooCommerce core target is 11.4.1, recorded in the [core evidence index](./core-11-4-1-evidence-index.md). The official [Products Report guide](https://woocommerce.com/document/woocommerce-analytics/products-report/) was checked on 2027-01-01. It lists SKU among the Products Report columns and describes sorting by SKU. The tagged [Products Report Controller](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/src/Admin/API/Reports/Products/Controller.php), [Products Stats Controller](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/src/Admin/API/Reports/Products/Stats/Controller.php), and [Products Stats DataStore](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/src/Admin/API/Reports/Products/Stats/DataStore.php) are the version-specific source references. The report UI is owned by the TanCommerce starter, while the report aggregation and CSV contract are owned by `tancommerce`.

TanCommerce product-group rows combine sold variants into one product/currency row. A parent product SKU is authoritative when present. For simple products without a parent SKU, a row may expose a SKU only when the sold variant rows associated with that product have exactly one distinct non-empty SKU. Multiple or missing variant SKUs produce an empty value. Unlinked and archived products do not receive inferred values. The SKU remains current catalog data and is not a historical order snapshot.

## Acceptance scenarios

| Scenario                                                                    | Expected result                                                                                                                |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| A product document has a parent SKU and has sales in multiple variants      | Every product/currency row displays the parent SKU.                                                                            |
| A simple product has one distinct SKU across its sold variants              | The product row displays that SKU.                                                                                             |
| A simple product has two distinct sold variant SKUs                         | The product row has an empty SKU. The report does not select an arbitrary variant SKU.                                         |
| A product has no SKU or its catalog record is unavailable                   | The row has an empty SKU and keeps its existing archived-product behavior.                                                     |
| Staff selects product totals and sorts by SKU ascending or descending       | Rows use SKU ordering, with existing deterministic product/currency tie-breaking. Missing SKUs sort as empty values.           |
| Staff exports product totals sorted by SKU                                  | The CSV contains the `sku` column in the product-row schema, and each data row has the same number of cells as the header.     |
| A shopper, guest, or unauthorized actor requests product report or CSV data | Existing staff authorization denies the request before order discovery. No new public catalog or order endpoint is introduced. |

## Evidence state

| Stage                  | State                          | Evidence                                                                                                                                         |
| ---------------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Specified              | Complete for this increment    | WooCommerce 11.4.1 target and official Products Report guide above, plus the row semantics and scenarios in this document.                       |
| Implemented            | Present in the local candidate | Core product report enrichment and SKU sorting, product-group CSV field, starter schema and table column, and focused regression tests.          |
| Locally verified       | Pending                        | Focused core and starter tests, `vp check`, and docs-link checks must pass before this stage can be marked complete.                             |
| Provider/host verified | Not applicable                 | The feature reads catalog report data and does not call a payment provider. A representative external host is not required for local acceptance. |
| Merged                 | Not established                | The candidate is not merged to `origin/main`.                                                                                                    |
| Released               | Not established                | No package release containing this increment is verified.                                                                                        |

## Limitations

SKUs are read from current catalog records, so later SKU edits can change old report labels. The single-SKU inference rule only uses sold variant rows available to the report. This increment does not add historical SKU snapshots, configurable report columns, WooCommerce's full sorting/filtering surface, or any broader M13 or WooCommerce parity claim.
