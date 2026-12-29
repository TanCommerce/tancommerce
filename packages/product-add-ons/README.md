# `@tancommerce/product-add-ons`

This extension provides CMS-managed product add-on groups and a server-side
resolver for selections and price adjustments. Checkout integration is still
required before selling configured products.

## Install and register

Install the package with a compatible `tancommerce` and TanStack CMS runtime.
Register `productAddOnsDefinition` from
`@tancommerce/product-add-ons/definition` alongside the commerce definition.
Register `productAddOnsCms()` from `@tancommerce/product-add-ons` in the CMS
runtime plugins.

## Configure groups

Create an unpublished Product add-on groups document in CMS admin. Enable it
when its fields are ready. Global groups apply to all products or to the listed
category IDs. A product group applies to one product and can exclude global
groups. Only one enabled product group is supported per product. Set
`position` to control display order.

The `fields` JSON contains stable field keys, labels and optional required flags.

```json
[
  {
    "key": "wrap",
    "label": "Gift wrap",
    "type": "choice",
    "required": true,
    "options": [
      { "key": "paper", "label": "Paper" },
      {
        "key": "box",
        "label": "Box",
        "price": { "mode": "flat", "amount": 500, "currency": "USD" }
      }
    ]
  },
  { "key": "message", "label": "Message", "type": "text", "maxLength": 100 }
]
```

Supported field types are `choice`, `checkbox` and `text`. Checkbox values are
arrays of option keys. Hidden options cannot be selected. Prices use minor units
for `flat` and `quantity`, and basis points for `percentage`. Flat applies once
per line, quantity multiplies by the line quantity, and percentage uses the
server's base merchandise line amount. Negative adjustments are supported while
the resulting line total remains nonnegative.

The public `tancommerceGetProductAddOns` operation returns applicable fields for
a published product. On the server, `loadProductAddOnGroups` loads the same
configuration and `resolveAddOns` validates selections against a trusted
catalog price, quantity and currency. Never accept an adjustment or price from
the shopper. These functions do not yet persist selections, reserve inventory,
or change cart and checkout totals.

See the [comparison and limitations](../../docs/woocommerce-parity/m14-product-add-ons.md).
