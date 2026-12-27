# Min/Max product-page guidance

The [Min/Max Quantities guide](https://woocommerce.com/document/minmax-quantities/)
describes shopper quantity constraints. The 11.4.1 core baseline and the
selected extension candidate are recorded in the [extension listing](./extensions-current-listing.md).
The licensed extension artifact and independent inventory approval remain open.

The starter accepts optional `commercePlugins` and `validationExtensions`.
To enable Min/Max, pass `minMaxQuantityCms()` in the former and
`minMaxQuantity()` in the latter from `@tancommerce/min-max-quantity`.
The starter rejects configurations that supply only one, so rules cannot silently
run without validation. The host must install a compatible
extension version. The starter does not install it automatically.

The product page shows public item, combined-product and category limits for
up to 100 distinct variants. Missing or unavailable guidance is omitted.
Checkout still applies the server-side validation extension to current rules.
Guidance does not authorize a purchase or change the quantity submitted.

The local CMS integration test registers the actual Min/Max plugin and
validation, seeds a private rule, and checks public guidance and disabled
configuration. Cart and checkout guidance, browser verification, larger variant
sets, published-consumer verification and full extension parity remain open.
