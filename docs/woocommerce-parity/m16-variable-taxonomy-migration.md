# M16 variable product categories and tags

The [WooCommerce 11.4.1 product REST controller](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/includes/rest-api/Controllers/Version3/class-wc-rest-products-controller.php)
exposes category and tag identities. The variable catalog REST planner uses
the same reviewed mappings as the [simple-product migration](./m16-simple-product-mapping.md),
with an additional `targetId` for each mapped term.

```json
{
  "categoryMappings": [
    {
      "sourceId": 2,
      "sourceName": "Shirts",
      "sourceSlug": "shirts",
      "targetId": "shirts",
      "path": ["Clothing", "Shirts"]
    }
  ],
  "tagMappings": [
    {
      "sourceId": 3,
      "sourceName": "Summer",
      "sourceSlug": "summer",
      "targetId": "summer",
      "targetName": "Summer"
    }
  ]
}
```

Supply these fields in the source snapshot. If any product supplies categories
or tags, supply that array for every product, including an empty array for a
verified absence. Map each source identity to an existing published CMS
category or tag. The staff operation verifies category ancestry and tag names
under collection locks and writes the native product relations. It never
creates taxonomy records. A changed or unpublished target blocks import.

For reconciliation include `targets.categories` and `targets.tags` when
bindings are present. Read authorized CMS records with `id`, `name`,
`published` and, for categories, `parent`. Include all category ancestors.
The comparison checks the observed ancestry and the product's assigned IDs.
Keep the observations alongside the existing protected rehearsal evidence.

The variable CSV planner also accepts Categories and Tags columns. Include
`categoryMappings` and `tagMappings` at the manifest root. Each category
mapping used by CSV must include its full source hierarchy as `sourcePath`,
for example `["Clothing", "Shirts"]`. Tags match the exact source name.
Ambiguous or unmapped values and taxonomy on variation rows block conversion.
Host verification of storefront navigation and production data remains required.
