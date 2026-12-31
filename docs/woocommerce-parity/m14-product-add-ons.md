# Product Add-Ons configuration and price resolution

The [official Product Add-Ons guide](https://woocommerce.com/document/product-add-ons/)
was reviewed on 2026-12-29. It describes global groups with optional category
targeting, product groups, global exclusion, multiple choice, checkboxes, text,
uploads, customer-defined prices, quantities, headings and date fields. It also
describes flat, quantity and percentage prices, including discounts. The
[marketplace listing](https://woocommerce.com/products/product-add-ons/)
reported 8.8.1 on the earlier snapshot. The current listing snapshot reports
8.8.2 as of 2026-12-31. A licensed 8.8.2 artifact and independent inventory
approval remain outstanding, so this evidence does not claim compatibility with
8.8.2.

The `@tancommerce/product-add-ons` extension owns its private CMS
configuration, public field projection and server-side selection and price
resolution. TanStack CMS supplies authoring and authorization. Core owns cart,
checkout, tax and order persistence. The current implementation supports
choice, checkbox, text, date, quantity, customer price and heading fields and rejects invalid, duplicate, hidden or
missing required selections. Prices use safe integer arithmetic, with percentage
rounding once per merchandise line. Currency mismatches and negative totals
fail closed.

Core now persists validated selections, reprices them for checkout, and uses
the adjusted line subtotal for coupons, tax, refunds and sales reporting.
Saved-cart restoration reprices selections. The starter can display selection fields and adjusted
totals when explicitly enabled. Group changes invalidate quotes. Other hosts
provide their own selection form. Configured marketplace, point-of-sale and UCP handoffs are unsupported
and reject the operation.

Private shopper file uploads and a safe subset of HTML descriptions are
covered below. WooCommerce import and extension-specific edge cases remain open. Staff order presentation is covered
for stored selections as described below. Provider-backed refund verification
remains open.
A safe subset of HTML descriptions is covered in
[description evidence](./m14-addon-descriptions.md).

The percentage basis and rounding are TanCommerce contracts pending executable
reference comparison. No extension parity claim is supported yet.

The [rule tests](../../packages/product-add-ons/tests/rules.test.ts) and
[CMS integration test](../../packages/core/tests/product-add-ons.test.ts) cover
targeting, price modes, invalid input, private configuration and public visibility.
The CMS integration test also exercises cart pricing, saved-cart restoration,
quote invalidation and checkout confirmation. The [starter test](../../packages/starter/tests/product-add-ons.test.tsx) covers field rendering, form parsing, and server rejection of forged selections. It supports PGlite and PostgreSQL
through `TANCOMMERCE_TEST_POSTGRES_URL`.

Date and heading behavior follows the [official field descriptions](https://woocommerce.com/document/product-add-ons/#add-on-types).
The server validates calendar dates and configured bounds and applies any
configured price. Headings cannot be submitted as selections. Date bounds are
a TanCommerce contract pending licensed reference comparison.

Quantity fields validate whole-number selections against merchant bounds. Their
price modes use the purchased product quantity. The exact quantity pricing
interaction remains subject to licensed reference comparison.

Customer-defined prices are bounded contributions in the product currency.
The server validates decimal precision and merchant-configured minor-unit
limits before adding the contribution once per line. Currency mismatches and
out-of-range values are rejected. The [official field guide](https://woocommerce.com/document/product-add-ons/#customer-defined-price)
describes the feature, while exact rounding and edge cases await licensed
reference verification.

Choice and checkbox defaults are validated against visible merchant options.
The starter supports dropdown and radio choices and preselects configured
defaults. The server still requires submitted selections for required fields
and never adds a default charge for an omitted optional field. Image choices
are available through CMS media references. The starter uses the CMS image
picker for merchant selection and renders labelled radio choices. Visible image
options require a canonical local media URL. Asset availability and permissions
remain governed by the host CMS. See the official [choice and checkbox guide](https://woocommerce.com/document/product-add-ons/#multiple-choice).

Text fields support single-line and multiline input, placeholders, length limits
and server-validated letter, number, alphanumeric and email restrictions.
Letter and number restrictions use Unicode character categories. These precise
validation rules remain subject to licensed reference comparison. See the
[official text field guide](https://woocommerce.com/document/product-add-ons/#short-text).

## Titles and descriptions

The [official field guide](https://woocommerce.com/document/product-add-ons/#multiple-choice)
describes label, heading and hidden title presentation and optional descriptions.
The starter supports those title styles and plain-text descriptions. Hidden
titles remain available to assistive technology. Descriptions are escaped by
React and associated with their controls. HTML formatting in descriptions is
unsupported pending a reviewed sanitization contract. Prices remain visible
when a title is hidden.

The starter CMS editor exposes field settings, option defaults, price modes,
limits and presentation controls. Its advanced JSON editor remains available
for direct edits. CMS validation rejects invalid definitions before saving.

## Field transfer

The [official guide](https://woocommerce.com/document/product-add-ons/#importing-and-exporting-add-ons)
describes copying fields between products and groups and between stores.
TanCommerce provides a versioned field-only JSON transfer format and a CMS
editor with explicit append and replace actions. Import validates definitions
and rejects duplicate keys on append. Group identity and targeting stay local
to the destination. Prices retain their original currency and require review.
Media references are copied as IDs and must be remapped or verified in the
destination store.
This format does not read WooCommerce clipboard or CSV data. Licensed format
verification and migration conversion remain open.

The [interchange tests](../../packages/product-add-ons/tests/interchange.test.ts)
cover round trips, invalid versions, size limits, duplicate keys and replacement.

## Staff order details

Authorized staff can see purchased add-on selections alongside each order line
in the starter. The display uses the stored field and option labels and values, even
when the group is later disabled. Older orders without label snapshots use
the stored keys and values. It does not look up current labels or expose
other extensions' configuration. React renders the values as text.

The core order administration contract accepts an optional `describeOrderLine`
callback. Hosts choose which extension descriptions to expose. Core validates
the bounded plain-text output after the per-order authorization check.
Malformed add-on snapshots show an unavailable message. The starter registers
the projection even when new add-on sales are disabled.

The [integration test](../../packages/core/tests/product-add-ons.test.ts)
covers a checkout with mocked Stripe capture, disabled configuration, authorized
and denied reads, and omission of raw configuration. The
[rendering test](../../packages/starter/tests/admin-order-line-descriptions.test.tsx)
checks escaping. Labels are derived from merchant configuration during server pricing and are
captured in the confirmed order. Repricing ignores submitted display labels
and regenerates them. Licensed reference and independent host verification
remain open.

## Prefilled quantities and prices

The [official field guide](https://woocommerce.com/document/product-add-ons/)
describes prefilled quantities and customer-defined prices. Merchants can
configure optional defaults within the field's bounds. The starter displays
them in the form, using the currency's minor-unit precision for prices.
The server still validates submitted selections and does not add a charge
when an optional field is omitted. Rule and starter tests cover valid defaults,
out-of-range configuration and rendered values. Exact licensed-reference
behavior remains unverified.

## Price display in cart and orders

The [WooCommerce customization guide](https://woocommerce.com/document/customize-product-add-ons/)
describes independent cart and order price display options. TanCommerce
supports these through `productAddOnsPricing({ displayPrices: { cart: true,
order: true } })`. Both options default to false. The workspace starter also
accepts `TANCOMMERCE_ADD_ON_CART_PRICES=true` and
`TANCOMMERCE_ADD_ON_ORDER_PRICES=true` when add-ons are enabled.

The server records each nonzero adjustment in the product currency as a
minor-unit amount. Quantity and percentage adjustments use the same line
calculation as pricing. The cart and checkout display the cart option, while
authorized order details and descriptions use the order option. Changing
the options invalidates the quote. Historical orders retain their captured
display values. Repricing ignores caller-supplied display amounts.

The [rule tests](../../packages/product-add-ons/tests/rules.test.ts),
[CMS integration tests](../../packages/core/tests/product-add-ons.test.ts)
and [starter tests](../../packages/starter/tests/product-add-ons.test.tsx)
cover independent display settings, unchanged totals, historical labels,
forged values and currency precision. The display uses en-US currency
formatting in the starter. Independent host and licensed-reference verification
remain open.

## Private file uploads

The [WooCommerce field guide](https://woocommerce.com/document/product-add-ons/#file-upload)
describes a file upload field. TanCommerce supports JPEG, PNG and PDF uploads,
with a merchant-selected maximum of up to 5 MiB and the usual optional
add-on price. Other formats remain unsupported.

The host supplies an `AddOnUploadAdapter` to
`productAddOnsPricing({ uploads: adapter })`. Its private storage must issue
cryptographically random 32-byte base64url IDs, keep records and bytes
immutable, scan files, and return `clean` only after a successful scan.
Pending and rejected files cannot be purchased. The host owns storage
security, retention, deletion, scanner operation and request rate limits.
The adapter must enforce the supplied owner, product, group and field scope.
The server checks those values, file signatures, allowed MIME types and size
again during cart changes and checkout. File signatures do not replace scanning.

Use `stageProductAddOnUpload` with the host-authenticated cart owner and the
submitted file. Never take the owner from a form field. The workspace starter
supports a host-configured `configureProductAddOnUploadStager` callback in
`product-add-on-uploads.server.ts`. Configure it alongside the pricing
extension, passing the same adapter to `stageProductAddOnUpload`. The starter
bounds multipart bodies to 6 MiB. Deployments should also enforce request and
rate limits at the host boundary. Without a configured stager, uploads fail
closed. Generated starters omit the workspace extension.

For the workspace starter, configure both the upload stager and reader in the
host's server initialization alongside the pricing extension. For example,
given a host-owned `privateUploads` adapter

```ts
configureProductAddOnUploadStager((input) =>
  stageProductAddOnUpload({ ...input, adapter: privateUploads }),
);
configureProductAddOnUploadReader((input) =>
  readAuthorizedProductAddOnUpload({ ...input, adapter: privateUploads }),
);
const pricing = productAddOnsPricing({ uploads: privateUploads });
```

The starter displays authorized download links in order details and serves
them through its staff-only attachment route. For other hosts, call
`readAuthorizedProductAddOnUpload` with the order,
line index, group and field and a host authorization callback. The helper
checks order access before requesting private bytes through `readForOrder`.
Serve the result as an attachment with a safely encoded filename,
`Cache-Control: private, no-store` and `X-Content-Type-Options: nosniff`.
Do not expose a public storage URL. The starter uses its authorized route when the reader is configured.

[Upload policy tests](../../packages/product-add-ons/tests/uploads.test.ts),
[CMS checkout and authorization tests](../../packages/core/tests/product-add-on-uploads.test.ts)
and [starter tests](../../packages/starter/tests/product-add-on-uploads.test.tsx)
cover scope isolation, rejected files, revocation, repricing, request limits
and authorized retrieval. A real private storage and scanner integration,
host authorization and licensed reference verification remain open.

## WooCommerce REST field conversion

The [official REST reference](https://woocommerce.com/document/product-add-ons-rest-api-reference/)
documents the edit-context product `addons` array and global group `fields` array.
The [product-specific examples](https://woocommerce.com/document/product-add-ons-api-manage-product-add-ons/)
show field and option shapes. These sources were reviewed on 2026-12-30.

Paste the array into Convert WooCommerce REST add-ons in the CMS field editor
and enter the source currency. Conversion creates reviewable TanCommerce
transfer data. Append or replace explicitly, then save the group. The destination
group retains its own product or category targeting and global exclusion setting.

For programmatic use, `importWooAddOnFields` accepts explicit source-image ID
to destination CMS media mappings and an optional destination upload policy.
The editor rejects image references and file fields that require these mappings.
Unsupported constraints, unknown fields, ambiguous prices and invalid defaults
are rejected for manual review. Pricing uses the selected source currency and
integer minor units or percentage basis points.

The [conversion tests](../../packages/product-add-ons/tests/woo-import.test.ts)
cover documented field types, prices, defaults and rejected mappings. The
[editor test](../../packages/starter/tests/product-add-on-fields-input.test.tsx)
checks review before replacement. Supported decoded CSV metadata cells are
described below. The WooCommerce clipboard format remains unverified. Licensed
reference execution and a deployed migration rehearsal remain open.

## Product CSV metadata cells

The [WooCommerce add-ons guide](https://woocommerce.com/document/product-add-ons/#importing-and-exporting-add-ons)
instructs merchants to retain the `Meta: _product_addons` column when exporting
product custom metadata. The [CSV troubleshooting guide](https://woocommerce.com/document/product-csv-import-suite/product-csv-import-suite-faq-troubleshooting/)
notes that serialized add-on data can also be exported as JSON. Both were checked
on 2026-12-30.

The starter field editor accepts a decoded cell from that column or the REST
edit-context JSON array. Programmatic callers can use `importWooAddOnMeta` from
the extension definition entry. CSV quoting must be removed by the CSV reader
first. The converter supports REST-shaped JSON and PHP scalar/array metadata
with bounded size, nesting and entry count for PHP data. It rejects PHP objects,
references, malformed byte lengths and duplicate PHP keys. The field converter
rejects unsupported properties. It
never executes PHP. Review the converted fields and explicitly append or replace
them before saving.

The tests use synthetic metadata cells, including UTF-8 byte lengths and
malicious inputs. Actual licensed extension exports, non-REST-shaped legacy
metadata and a deployed migration rehearsal remain unverified. The helper does
not infer product targeting, media mappings or upload policies.

For a batch preview, run `node scripts/woocommerce-parity/migration-addon-csv.mjs /protected/manifest.json`.
The manifest supplies a `csvPath` relative to the manifest, `woocommerceVersion`
set to `11.4.1`, a `currency`, and `mappings` containing `sourceProductId`,
`productId` and an explicit `excludeGlobal` boolean for each product with metadata.
The CSV needs unique ID, Type and Meta: _product_addons columns. Optional
`images` and `uploadPolicy` have the same meaning as in the field converter.

The preview emits disabled product groups for review. It performs no writes.
Missing mappings, duplicate IDs, unsupported types and invalid metadata prevent
all group output. Resolve global groups separately and verify destination product
IDs, existing groups and exclusion settings before saving. Variation-specific
metadata and clipboard formats are outside this preview. Protect the manifest,
CSV and output as merchant data.

## Applying reviewed product groups

Hosts can opt into `productAddOnsCms({ authorizeImport })`. The callback receives
the CMS session, storage transaction, destination product ID and group ID. It
must verify the destination belongs to the staff member's store and that the
source-to-destination mapping is approved. Deny access when the mapping or
ownership cannot be established. The operation also requires a CMS admin or
editor session with collection read and create access.

Send up to 25 groups from the CSV preview to `tancommercePreviewWooAddOnImport`.
After reviewing the group contents and the returned counts, send the same groups
and `previewToken` to `tancommerceImportWooAddOns`. Both operations recheck
authorization and current state. The token binds the reviewed contents and does
not replace authorization. Each batch creates disabled, private groups only.
Existing identical groups are left unchanged. A different group for the same
product or a changed group with the same ID blocks the batch. Review and enable
each group through the CMS after resolving global rules and verifying prices.
The operation requires atomic storage and collection locks.

After building, run `pnpm --dir packages/starter run woo-addon-import:verify-host`.
The built CMS/PGlite check verifies staff denial, preview, creation of a private
disabled group and an unchanged replay. Integration tests also cover denied
product mappings, changed contents, duplicate targets and rejected batches.
A deployed host must verify its own authorization callback and licensed source
exports before cutover.
