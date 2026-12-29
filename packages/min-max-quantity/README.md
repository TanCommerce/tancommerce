# `@tancommerce/min-max-quantity`

An optional TanCommerce extension for product, variant, category, and order
quantity limits, merchandise-value limits, and purchase multiples. It requires the commerce
validation extension API in TanCommerce core.

## Install

First follow the [core installation guide](https://github.com/TanCommerce/tancommerce/blob/main/docs/core-usage-reference.md#add-tancommerce-to-an-existing-cms-app) to prepare the compatible CMS and install core. The extension requires `@tanstack/cms-core@0.1.0` and a compatible TanCommerce core version. Check the published package's peer requirements before installing it. Then install the extension:

```bash
pnpm add @tancommerce/min-max-quantity@latest
```

The `latest` tag selects the stable 0.x release.

Keep the same CMS runtime across the host and extension. Check the installed extension's peer requirements when choosing core versions.

## Configure the extension

Register its definition in your CMS definition alongside your TanCommerce
definition, then register its CMS runtime and validator in your CMS config:

```ts
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import { createTancommerceDefinition } from "tancommerce/definition";
import { minMaxQuantityDefinition } from "@tancommerce/min-max-quantity/definition";

export const commerceDefinition = createTancommerceDefinition({ cart: true });
export const definition = defineCmsDefinition({
  collections: [],
  plugins: [commerceDefinition, minMaxQuantityDefinition],
});
```

```ts fixture=shopperResolver
import { defineCms } from "@tanstack/cms-core";
import { tancommerce } from "tancommerce";
import { minMaxQuantity, minMaxQuantityCms } from "@tancommerce/min-max-quantity";
import { definition, commerceDefinition } from "./cms.definition";

export const cms = defineCms(definition, {
  blockTypes: [],
  plugins: [
    tancommerce({
      definition: commerceDefinition,
      resolveCartOwner: resolveYourVerifiedShopper,
      validationExtensions: [minMaxQuantity()],
    }),
    minMaxQuantityCms(),
  ],
});
```

## Create and apply rules

Create the single quantity rule set in CMS admin and add rules using a product,
variant, or product category ID. A variant rule supplies that variant's
individual limits. Set
`combineVariations: true` on a product rule to also check its min, max, and step
against the summed quantity across that variable product's selected variants.
When both rules exist, both the combined product limits and that variant's
individual limits apply. The public limits operation returns the effective
individual `min`, `max`, and `step`, plus `combinedProductRule` when combined
limits also apply. The combined option is rejected for non-variable products
and variant-scoped rules. Values are positive whole numbers. Maximum and
multiple rules apply to cart changes; minimums apply at checkout. A zero value
leaves an optional constraint unset. Removing an item is always allowed. Rule
changes invalidate a reviewed quote. Rules are private to staff and are not
exposed via the CMS public collection API.

Set `minOrderQuantity` and `maxOrderQuantity` on the single rule set to limit
the total eligible item count across the cart. The minimum is checked at
checkout and the maximum is checked when cart changes are reviewed. A product
rule may set `excludeFromOrderRules: true` to omit that product's quantities
and merchandise value from order-level rules. Its product and variant limits
still apply.

Set `minOrderValue` and/or `maxOrderValue` to whole minor-unit amounts and set
`orderValueCurrency` to the matching three-letter currency code. Zero disables
each bound. TanCommerce adds the server-priced current unit amount times
quantity for eligible cart lines. This merchandise basis uses the active
catalog price and excludes coupon discounts, tax, shipping, and fees. The
minimum is checked at checkout. The maximum is checked for cart changes and
checkout. If the cart currency differs from `orderValueCurrency`, validation
fails closed. No currency conversion is performed. This bounded basis is a
TanCommerce contract and does not claim to reproduce every WooCommerce
Min/Max Quantities order-value calculation.

The public `tancommerceGetOrderQuantityRule` operation returns configured
quantity and value limits, including the configured value currency. Server-side
validation remains authoritative. Changing any rule invalidates the reviewed
checkout quote.

Add category rules with `scope: "category"` and the product category ID as
`targetId`. The category minimum, maximum, and purchase multiple apply to the
sum of quantities from products assigned directly to that category. Every
directly assigned category rule is evaluated independently, so a product
assigned to multiple categories participates in each matching category rule.
A product rule overrides the matching quantity type for that product's
contribution. For example, a product minimum removes that product's quantity
from the category minimum total while its quantity can still count toward the
category maximum and purchase multiple. Set
`excludeFromCategoryRules: true` on a product rule to omit the product from all
category rules. Its product and variant rules continue to apply.

The public `tancommerceGetQuantityRule` operation includes matching category
rules in `categoryRules` when the variant's product belongs to those categories.
This category information is resolved from stored product data. Cart and
checkout requests cannot supply or override category membership. The operation
returns category aggregates as display guidance. Checkout validation remains
authoritative.

WooCommerce's current documentation does not define whether a category rule
also applies through parent/child category ancestry or how multiple matching
category rules should be prioritized. This implementation uses direct product
category assignments and evaluates each matching category rule independently.
Parent-category inheritance remains an explicit parity gap pending verification
against a pinned extension artifact.

The core product CSV operations support the five WooCommerce Min/Max product
meta fields for simple products when this extension is registered. Category,
order, and variation rules are not imported or exported by this integration.
The WooCommerce field `minmax_category_group_of_exclude` maps only to
`excludeFromCategoryGroupRules`. TanCommerce's broader
`excludeFromCategoryRules` setting is not representable by that WooCommerce
field and appears in export omissions instead of being narrowed silently. The
extension REST API and product CSV rule behavior for categories, orders, and
variations remain unsupported.

## Checkout consistency

Checkout confirmation locks the cart's product records, configured category
records, and the quantity-rule collection until the reservation transaction
completes. CMS rule-set changes are serialized with confirmation. If the rule
set changes before confirmation acquires its locks, checkout requires a fresh
review. This requires the CMS Postgres adapter's atomic transaction and
collection-lock support; unsupported storage fails closed.

## Display quantity limits

The public `tancommerceGetQuantityRule` CMS operation accepts a `variantId`
and returns the effective `{ min, max, step }` for a public product variant.
For combined rules, it also returns `combineVariations: true` and a
`combinedProductRule` object. When the product has category rules, it returns
them in `categoryRules`, even when no individual rule is set. It returns `null`
when neither an individual nor a category rule applies. Use these values to
present constraints before adding an item; server validation remains
authoritative.

For multiple public variants, `tancommerceGetQuantityRules` accepts up to 100
`variantIds` and returns an array of `{ variantId, rule }` entries. Duplicate,
unpublished, inactive, external and unknown variants are omitted, as are variants
without applicable rules. The single-variant operation remains available.
The starter batches larger pages and falls back to the single-variant operation
when an older extension does not expose the batch operation.

## Order-value limits and tax

Order-value limits require a server-side `resolveOrderValue` callback passed to
`minMaxQuantity({ resolveOrderValue })`. Return one row per cart variant with
its currency and tax-inclusive line amount in minor units, before coupons and
excluding shipping and fees. Return `null` when the host cannot determine the
amounts. Missing, duplicate, mismatched or invalid rows block value validation.

Use the same trusted catalog and tax policy as checkout. The callback receives
the current server-priced items and, during checkout, the owner-scoped shipping
and billing destinations when available. The host selects its tax address basis,
product tax classes, exemption policy and rounding. Do not use amounts or tax
claims supplied by the browser. At cart mutation time no destination is supplied,
so the host must define its store-base estimate or return `null`. Checkout
recalculates the values with the selected destination and includes them in the
quote version. Stores without order-value limits do not need this callback.

The starter provides `createCmsMinMaxOrderValueResolver` in
`src/checkout-server.ts`. Pass its result as `resolveOrderValue` when
registering `minMaxQuantity`. Supply the same tax policy overrides used by
the checkout tax resolver. The helper reads published CMS tax rates and
product tax profiles and uses the store tax address for the cart estimate.

The [tax integration evidence](../../docs/woocommerce-parity/m14-minmax-tax-basis.md)
describes the supported boundary and remaining reference verification.
