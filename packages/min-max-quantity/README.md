# @tancommerce/min-max-quantity

An optional TanCommerce extension for product and variant minimums, maximums,
and purchase multiples. It requires a TanCommerce version with the commerce
validation extension API.

Install the published alpha with a compatible core version and the CMS core
peer dependency. Version `0.1.0-alpha.1` requires `tancommerce` version
`0.1.0-alpha.1` or later and `@tanstack/cms-core@0.1.0`:

```bash
pnpm add @tancommerce/min-max-quantity@0.1.0-alpha.1 tancommerce@0.1.0-alpha.1
```

Prepare and install the compatible CMS packages as described in the
[core installation guide](../core/README.md#install-the-alpha), preserving the
same CMS runtime across the host and extension.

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

Create the single quantity rule set in CMS admin and add rules using a product
or variant ID. A variant
rule replaces the product rule for that variant. Product rules apply to each
variant independently; combining variations is not supported. Values are
positive whole numbers. Maximum and multiple rules apply to cart changes;
minimums apply at checkout. A zero value leaves an optional constraint unset.
Removing an item is always allowed. Rule changes invalidate a reviewed quote.
Rules are private to staff and are not exposed via the CMS public collection API.

Checkout confirmation locks the rule set and the singleton collection until
the reservation transaction completes. CMS rule-set creation, updates and
deletion are serialized with confirmation. If the rule set changes before
confirmation acquires its locks, checkout requires a fresh review. This requires
the CMS Postgres adapter's atomic transaction and collection-lock support;
unsupported storage fails closed.

The public `tancommerceGetQuantityRule` CMS operation accepts a `variantId`
and returns the effective `{ min, max, step }` for a public product variant,
or `null` when no rule applies. Use it to present constraints before adding
an item; server validation remains authoritative.
