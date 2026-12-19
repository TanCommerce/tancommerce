# `@tancommerce/min-max-quantity`

An optional TanCommerce extension for product and variant minimums, maximums,
and purchase multiples. It requires the commerce validation extension API in
TanCommerce core.

## Install

First follow the [core installation guide](https://github.com/TanCommerce/tancommerce/blob/main/packages/core/README.md#add-tancommerce-to-an-existing-cms-app) to prepare the compatible CMS and install core. The workspace extension requires `@tanstack/cms-core@0.1.0` and `tancommerce >=0.1.0-alpha.11` as peers. Check the published package's peer requirements before installing it. Then install the extension:

```bash
pnpm add @tancommerce/min-max-quantity@alpha
```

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

Create the single quantity rule set in CMS admin and add rules using a product
or variant ID. A variant rule supplies that variant's individual limits. Set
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
from the order count. Its product and variant limits still apply. The public
`tancommerceGetOrderQuantityRule` operation returns only the configured order
minimum and maximum. Server-side validation remains authoritative. This
extension currently measures item count, so order-value limits and category
inclusion or exclusion rules are not supported.

## Checkout consistency

Checkout confirmation locks the rule set and the singleton collection until
the reservation transaction completes. CMS rule-set creation, updates and
deletion are serialized with confirmation. If the rule set changes before
confirmation acquires its locks, checkout requires a fresh review. This requires
the CMS Postgres adapter's atomic transaction and collection-lock support;
unsupported storage fails closed.

## Display quantity limits

The public `tancommerceGetQuantityRule` CMS operation accepts a `variantId`
and returns the effective `{ min, max, step }` for a public product variant,
or `null` when no rule applies. For combined rules, it also returns
`combineVariations: true` and a `combinedProductRule` object. Use these values
to present constraints before adding an item; server validation remains
authoritative.
