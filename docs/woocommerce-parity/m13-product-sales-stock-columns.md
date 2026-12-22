# M13 product sales variant stock columns

## Reference and boundary

The comparison baseline is WooCommerce core 11.3.2, tag commit `aada54f1a9169e352e1bb32be99a5949dbafe6d7`, frozen in the approved parity inventory on 2026-12-14. The official [Products Report guide](https://woocommerce.com/document/woocommerce-analytics/products-report/) was checked on 2026-12-22. It lists Status and Stock quantity as Products Report columns. The pinned [Products Stats Controller](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/src/Admin/API/Reports/Products/Stats/Controller.php) and [DataStore](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/src/Admin/API/Reports/Products/Stats/DataStore.php) remain the version-specific implementation references.

This increment adds current inventory status and quantity to TanCommerce's existing variant sales rows. The `tancommerce` product report operation reads the existing `product_variant` inventory fields and product backorder default under its existing authenticated staff and collection-read checks. The starter renders the values in the CMS admin table. It adds no storage fields, provider calls, or TanStack CMS API changes.

## Acceptance scenarios

| Scenario                                                                                                          | Expected result                                                                                                                         |
| ----------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| A sold variant currently tracks positive inventory                                                                | The variant row shows its current quantity and `In stock`.                                                                              |
| A sold variant tracks zero inventory and its effective policy forbids backorders                                  | The row shows quantity zero and `Out of stock`.                                                                                         |
| A sold variant tracks zero inventory and its effective product or variant policy allows backorders                | The row shows quantity zero and `On backorder`.                                                                                         |
| A sold variant does not track inventory and has a valid explicit stock status                                     | The row shows that status and `Not tracked` in the quantity column.                                                                     |
| Current inventory fields are missing or malformed                                                                 | The sales row and saved sales values remain visible. Stock status and quantity are `Unavailable`.                                       |
| The current product record is missing and a tracked variant with zero stock inherits its product backorder policy | Stock status is `Unavailable` because the effective policy cannot be established. Sales remain visible with the archived-product label. |
| An unauthorized actor requests the product report or lacks product/variant collection read access                 | The existing report access checks deny the request. No inventory is returned.                                                           |
| Staff exports the existing product sales CSV                                                                      | CSV rows and fields remain unchanged and do not imply a stock snapshot.                                                                 |

## Evidence state

| Stage                  | State                                | Evidence                                                                                                                                                                                                                                                                             |
| ---------------------- | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Specified              | Complete for this increment          | WooCommerce 11.3.2 references above and the acceptance scenarios in this document.                                                                                                                                                                                                   |
| Implemented            | Complete in this worktree            | Product sales variant rows carry a three-state stock-data availability value, current tracked quantity when available, and current stock status. The starter adds Status and Stock columns to variant mode. Product mode is unchanged.                                               |
| Locally verified       | Complete                             | Focused core and starter report suites passed 65/65. `tancommerce` and `@tancommerce/starter` builds passed. `vp check` passed with no lint or type errors, `vp run test:hygiene` passed, and `git diff --check` passed. The starter build emitted its existing large-chunk warning. |
| Hosted CI              | Pending                              | Record exact-head PR checks after they pass.                                                                                                                                                                                                                                         |
| Provider/host verified | Not established for an external host | The report calls no payment provider. No deployed tenant host was exercised.                                                                                                                                                                                                         |
| Merged                 | Not merged                           | No merged PR evidence exists for this increment.                                                                                                                                                                                                                                     |
| Released               | Not established                      | No package publication or release-artifact verification has occurred.                                                                                                                                                                                                                |

## Known limitations and parity exclusions

- Stock values are current catalog observations, not historical values from the sales date range.
- These columns are available only in the variant sales view. Product-mode rows do not aggregate every current child variant, including variants with no sales in the selected period, so parent-level status and quantity remain open.
- TanCommerce distinguishes tracked, untracked, and unavailable quantity. WooCommerce's guide does not specify how its product-level quantity is aggregated across variable-product variations. No executable WooCommerce 11.3.2 instance was compared.
- This does not add stock valuation, reservations, incoming inventory, locations, historical inventory, or inventory changes. It does not establish full Products Report, M13, or M08 core parity.
