# `@tancommerce/product-add-ons`

This extension provides CMS-managed product add-on groups and a server-side
resolver for selections and price adjustments. Register its pricing extension
with TanCommerce to enforce selections during cart and checkout.

## Install and register

Install the package with a compatible `tancommerce` and TanStack CMS runtime.
Register `productAddOnsDefinition` from
`@tancommerce/product-add-ons/definition` alongside the commerce definition.
Register `productAddOnsCms()` from `@tancommerce/product-add-ons` in the CMS
runtime plugins. Pass `itemPricingExtensions: [productAddOnsPricing()]` to
`tancommerce()`, importing `productAddOnsPricing` from the runtime entry. The
pricing extension is required for server enforcement.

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

Supported field types are `choice`, `checkbox`, `text`, `date`, `quantity`,
`customer-price`, `file` and `heading`.
A date accepts an ISO calendar date and optional `minDate` and `maxDate`
bounds. A heading groups fields and cannot be selected. Date selections can
carry a price using the same modes as text. Checkbox values are
arrays of option keys. Hidden options cannot be selected. Prices use minor units
for `flat` and `quantity`, and basis points for `percentage`. Flat applies once
per line, quantity multiplies by the line quantity, and percentage uses the
server's base merchandise line amount. Negative adjustments are supported while
the resulting line total remains nonnegative.

Choice fields support `display: "select"`, `"radio"` or `"images"`.
Image choices require a CMS media reference such as `/api/media/asset-id` on
each visible option. The starter uses the CMS media picker to select images.
Use option labels to identify the choice for shoppers using assistive technology.
Fields also accept `titleStyle` values `label`, `heading` or `hidden` and an
optional plain-text `description`. Hidden titles remain accessible to screen
readers. A safe subset of description formatting is rendered in the starter.

The public `tancommerceGetProductAddOns` operation returns applicable fields for
a published product. On the server, `loadProductAddOnGroups` loads the same
configuration and `resolveAddOns` validates selections against a trusted
catalog price, quantity and currency. Never accept an adjustment or price from
the shopper.

Pass selections to `tancommerceSetCartItem` in its `configuration` field.

```json
{
  "variantId": "variant-id",
  "quantity": 2,
  "configuration": {
    "product-add-ons": [{ "groupId": "group-id", "fieldKey": "wrap", "value": "box" }]
  }
}
```

The server validates and reprices selections for checkout and saved-cart
restoration. Changes to applicable groups invalidate previous checkout quotes.
The starter displays selection fields and adjusted totals when enabled with
`TANCOMMERCE_PRODUCT_ADD_ONS=true`. The starter registers the CMS plugin and
pricing extension together. Other hosts provide their own selection form.
Marketplace, point-of-sale and UCP handoffs with configured lines are currently
unsupported and fail closed.

See the [comparison and limitations](../../docs/woocommerce-parity/m14-product-add-ons.md).

## Transfer fields between groups

The starter's CMS field editor offers an export text and explicit append or
replace actions. Copy the exported text into the destination group's editor,
review the result and save the group. Appending rejects duplicate field keys.
The structured editor supports field settings, option defaults, prices and
limits. The advanced JSON editor remains available for direct edits.
Exported data contains field definitions and prices, and excludes group identity
and product or category targeting. Review currency and prices before enabling
the destination group. Media references must be remapped or verified in the
destination store.

Hosts can import `exportAddOnFields`, `importAddOnFields` and
`mergeAddOnFields` from `@tancommerce/product-add-ons/definition` to implement
the same workflow. The versioned TanCommerce format is not the WooCommerce
clipboard or CSV format.

For WooCommerce REST field conversion, import `importWooAddOnFields` from the
same definition entry. Supply the edit-context `addons` array or global group
`fields` array and the source currency.

```ts
const fields = importWooAddOnFields(wooFields, {
  currency: "USD",
  images: { "42": "/api/media/destination-image" },
});
```

The converter validates the result and rejects unsupported settings. File
fields require an explicit `uploadPolicy`. Review field prices and destination
targeting before enabling the group. The starter editor converts pasted arrays
into transfer data for review.

Use `importWooAddOnMeta(cell, { currency: "USD" })` from the same definition entry
for a decoded `Meta: _product_addons` CSV cell. Remove CSV quoting with a CSV
reader first. The helper accepts REST-shaped JSON or PHP scalar and array data
and rejects unsupported shapes. Actual licensed exports and clipboard formats
still require verification. Supply destination image mappings and upload policies
when applicable, and review the result before saving.

## Historical order details

Server pricing stores field and option labels with validated selections.
Repricing discards any submitted display labels and derives them from the
current merchant configuration. Order administration can register
`describeProductAddOnOrderLine` as its `describeOrderLine` callback to show
the purchased labels even after a group is renamed or disabled. Older orders
without label snapshots display their stored keys and values.

## Private uploads

File fields require a host-owned `AddOnUploadAdapter` passed to
`productAddOnsPricing({ uploads: adapter })`. Set `maxBytes` up to 5 MiB and
`mimeTypes` to a nonempty subset of `image/jpeg`, `image/png` and
`application/pdf`. The adapter must store immutable private files under
cryptographically random 32-byte base64url IDs and mark only scanned files
clean. It must enforce owner and product, group and field scope.

Call `stageProductAddOnUpload` with the authenticated cart owner and file.
The returned ID is the field selection value. Checkout resolves it again for
the current owner. To retrieve a purchased file, call
`readAuthorizedProductAddOnUpload` with the order, line index, group, field
and a host authorization callback. Implement `readForOrder` on the adapter
to return the private bytes and their immutable record. Serve downloads as
attachments with private, no-store caching and nosniff headers.

The host owns request limits, scanning, storage lifecycle and authorization.
See the [parity evidence](../../docs/woocommerce-parity/m14-product-add-ons.md)
for the workspace starter integration and verification limits.

## Applying reviewed WooCommerce groups

The server plugin can opt into `productAddOnsCms({ authorizeImport })`. Supply a
host callback that checks the staff session, destination product ownership and
approved source mapping using the supplied transaction. Without the callback,
the import operations are unavailable.

Preview up to 25 disabled product groups with
`tancommercePreviewWooAddOnImport`, then submit the same groups and returned
`previewToken` to `tancommerceImportWooAddOns`. Both calls require CMS staff
collection access. The import rechecks permissions and existing groups, creates
private disabled groups, and leaves identical groups unchanged. Conflicts
prevent the batch. Review and enable the groups in the CMS after import.
Atomic storage and collection locks are required.
