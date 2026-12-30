# M14 Min/Max product CSV evidence

## Reference snapshot and scope

References were checked on 2026-12-23. The earlier M02 product CSV
implementation was compared with WooCommerce 11.3.2 at tag commit
`aada54f1a9169e352e1bb32be99a5949dbafe6d7`, frozen on 2026-12-14.
WooCommerce's official release page lists 11.4.1 as the latest stable core
release, dated 2026-12-17. The
[official release list](https://developer.woocommerce.com/releases/) is the
source for that release date. The parity baseline needs review before a
current-core parity claim.

The official [Min/Max Quantities listing](https://woocommerce.com/products/minmax-quantities/)
shows version 5.4.1, requires WooCommerce 11.3 or newer, and reports testing
with WooCommerce 11.4. The extension version is not frozen for this project
because a licensed 5.4.1 executable and artifact digest have not been inspected.
The [extension documentation](https://woocommerce.com/document/minmax-quantities/)
states that only product-level rules can be imported or exported with the
built-in WooCommerce product CSV tool, with custom metadata enabled. It names
five fields: `minimum_allowed_quantity`, `maximum_allowed_quantity`,
`group_of_quantity`, `minmax_cart_exclude`, and
`minmax_category_group_of_exclude`.

The [WooCommerce product CSV documentation](https://woocommerce.com/document/product-csv-importer-exporter/)
describes custom metadata export and the core product CSV workflow. The
documentation says WooCommerce 11.4 and later adds an `MPN` column for products
and variations. The M02 simple-product CSV path now includes the 11.4.1 `MPN`
column and stores product MPN text. TanCommerce also stores and exposes
variation MPN text in the CMS and catalog APIs, while variable-product CSV
rows and variation MPN CSV mapping remain unsupported. This slice establishes
product-rule CSV coverage only for supported simple products and does not claim
full Min/Max extension parity.

## Ownership and dependencies

The core `tancommerce` package owns the existing product CSV operations and a
small registration contract for extension-owned metadata. The existing
`@tancommerce/min-max-quantity` package owns the WooCommerce field names,
validation, mapping, and writes to its native private `quantity_rule`
collection. TanStack CMS supplies collection permissions, operations, and
`commitDocument` audit/revision behavior. The integration follows the pinned
CMS [operations registry](https://github.com/TanStack/cms/blob/41e86d5baadbfb75f15354a5ce45a790b9bb54e6/docs/mcp/operations-registry.md)
and [collection access guidance](https://github.com/TanStack/cms/blob/41e86d5baadbfb75f15354a5ce45a790b9bb54e6/docs/architecture/authentication.md).
No custom admin UI, WordPress data model, or CMS upstream change is introduced.

The importer requires atomic storage and a collection lock for the private
quantity-rule singleton. CMS staff need read/create/update/publish permission
for that private collection because the CMS `commitDocument` path checks
publish permission even when the stored rule document remains unpublished.
Anonymous and viewer sessions remain unable to read or mutate it. Product CSV
updates continue to require the core importer's existing staff permissions.

Dependencies are the existing simple-product CSV import/export and Min/Max
rule evaluator. Checkout behavior is unchanged. This does not replace or
duplicate the checkout reliability specification.

## Accepted mapping and observable outcomes

| WooCommerce custom-meta field      | TanCommerce rule field                  | CSV behavior                                                             |
| ---------------------------------- | --------------------------------------- | ------------------------------------------------------------------------ |
| `minimum_allowed_quantity`         | product `min`                           | Positive whole number sets a limit. Blank or zero clears it.             |
| `maximum_allowed_quantity`         | product `max`                           | Positive whole number sets a limit. Blank or zero clears it.             |
| `group_of_quantity`                | product `step`                          | Positive whole number sets a purchase multiple. Blank or zero clears it. |
| `minmax_cart_exclude`              | product `excludeFromOrderRules`         | `yes` or `no`, case-insensitive.                                         |
| `minmax_category_group_of_exclude` | product `excludeFromCategoryGroupRules` | `yes` or `no`, case-insensitive.                                         |

Each CSV row applies metadata after its product is created or matched by the
existing SKU-only update flow. Imports merge omitted extension columns with
existing rule values and validate the resulting product minimum/maximum pair.
Supplying all extension fields with blank cells clears those product-level
fields. Writes use the existing CMS rule collection and preserve unrelated
category/order rules and other product-rule properties.

The category Group-of exclusion maps only to
`excludeFromCategoryGroupRules`. TanCommerce's broader
`excludeFromCategoryRules` is not exported as the narrower WooCommerce field.
Export returns a row-level omission explaining this unsupported mapping.

## Acceptance scenarios

| Scenario                                                                                    | Independently observable expected outcome                                                                                                                            |
| ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Export a simple product with min 2, max 8, order exclusion, and category Group-of exclusion | The CSV includes the exact five `Meta:` headers and row values `2`, `8`, blank, `yes`, `yes`.                                                                        |
| Preview and import those fields against an existing product SKU                             | Preview is ready, import reports one updated product, and the private rule document stores the product values.                                                       |
| Apply a product step or Group-of exclusion while the product has a category Group-of rule   | The product keeps its product rule and is not evaluated against the category multiple. Public category guidance reports no effective category step for that product. |
| Import a minimum above the stored maximum through a partial CSV                             | Preview returns a row and field error. Product and quantity-rule documents remain unchanged.                                                                         |
| Import a negative/non-integer limit or a value other than `yes`/`no`                        | Import reports invalid and changes neither catalog nor quantity-rule data.                                                                                           |
| Supply an unregistered `Meta:` column                                                       | Preview rejects the unsupported column. No generic extension metadata is written.                                                                                    |
| Export a product with TanCommerce's broad category exclusion but no Group-of exclusion      | The CSV does not set the WooCommerce Group-of exclusion to `yes`; the result includes an explicit omission.                                                          |
| Export or import as a viewer or anonymous user                                              | Staff-only CSV access and private rule collection access deny or withhold rule data.                                                                                 |
| Import on storage without atomic transactions or collection locking                         | The operation fails closed before accepting extension rule writes.                                                                                                   |

Automated coverage is in
`packages/core/tests/min-max-product-csv.test.ts`. The CMS/PGlite integration
uses real registered CMS operations and checks both resulting documents and
shopper-facing rule behavior.

## Evidence state

| Stage                  | State                                   | Evidence                                                                                                                                                                                                                                                                                                                                                                                                      |
| ---------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Specified              | Bounded product-level mapping specified | This file and the official references above.                                                                                                                                                                                                                                                                                                                                                                  |
| Implemented            | Merged to `origin/main`                 | Core CSV extension contract and Min/Max mapping are included in PR [#309](https://github.com/TanCommerce/tancommerce/pull/309), merge commit `cdf2d4cc7f9a185b4c6c2836531100c5f8696316`.                                                                                                                                                                                                                      |
| Locally verified       | Passed                                  | Five focused CMS/PGlite scenarios passed, including the missing collection-lock failure case. On 2026-12-23, the full core suite passed with 1,080 tests passed and 24 skipped, across 146 passed and two skipped files, with no type errors. The workspace build passed all nine tasks. Repository `vp check` passed across 597 files. Hygiene, relative-link, publint, declaration, and diff checks passed. |
| Provider/host verified | Not performed                           | Local CMS/PGlite is not a separately deployed consumer host. The licensed WooCommerce extension artifact has not been executed.                                                                                                                                                                                                                                                                               |
| Merged                 | Merged                                  | PR [#309](https://github.com/TanCommerce/tancommerce/pull/309) merged on 2026-12-23. Hosted changeset, docs, workspace verification, both core test shards, quantity-rule concurrency, CodeQL, and final readiness checks passed.                                                                                                                                                                             |
| Released               | Not released                            | No package publication or release evidence is claimed.                                                                                                                                                                                                                                                                                                                                                        |

## Limitations and parity gates

- The M14 rules were first implemented against the frozen 11.3.2 core
  comparison. The MPN follow-up records one WooCommerce 11.4.1 CSV delta. It
  does not roll every existing parity row forward to 11.4.1 or establish full
  current-core CSV behavior.
- Min/Max extension 5.4.1 is the current listing snapshot, not an approved
  executable baseline. Versioned extension behavior and an artifact digest
  remain unverified.
- CSV import/export is limited to simple-product rules supported by the
  TanCommerce core importer. Variable products, variation-level rules,
  category rules, order rules, and the extension REST API are not included.
- TanCommerce uses a private rule singleton and its own rule model. This
  mapping does not establish complete parity for product editor surfaces,
  storefront quantity controls, cart and checkout surfaces, product/category
  precedence, express checkout, bundles, subscriptions, or every host adapter.
- Empty or zero numeric metadata means no product-level limit in this
  integration. The result may differ from an untested Min/Max 5.4.1 artifact.
- This slice does not close M14, M08 core parity, or the selected Min/Max
  extension parity gate.

## Variable products and variations

The [Min/Max guide](https://woocommerce.com/document/minmax-quantities/#transfer-product-rules-by-csv)
documents five product-level metadata columns and separately describes
[variation rules](https://woocommerce.com/document/minmax-quantities/#variation-rules).
The workspace now exports registered metadata on variable parents and their
variations. The native variable catalog import accepts registered `csvMeta`
fields for each target, validates them with the extension and writes them
within the catalog transaction. Unknown fields and invalid bounds are rejected.
An unchanged retry leaves the quantity-rule revision unchanged.

For a Woo CSV migration, set `options.includeQuantityRules` to `true` in the
variable CSV manifest. The planner maps the five recognized columns to the
parent or variation row. Without this option, metadata headers are rejected.
Review the preview, apply with the Min/Max extension configured, and export
the resulting catalog to compare the metadata. Blank cells clear the
corresponding field on an existing rule. Applying an import can therefore
change existing quantity rules.

The [CMS tests](../../packages/core/tests/min-max-product-csv.test.ts)
verify parent and variation values in the exported CSV, staff authorization,
invalid input, and retry behavior. The [planner tests](../../scripts/woocommerce-parity/migration-variable-csv.test.mjs)
cover explicit opt-in and invalid cells. Category and order rules are outside
these columns. Combined-variation settings and broader category exclusions
are reported as omissions when present. The extension guide documents
product-level CSV transfer. The variation-row mapping is a TanCommerce
integration whose WooCommerce 5.4.1 behavior still requires licensed
artifact verification. This does not establish full extension parity.
