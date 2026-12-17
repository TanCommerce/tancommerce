# TanCommerce

TanCommerce adds commerce APIs and Stripe-first checkout to [TanStack CMS](https://github.com/TanStack/cms). It provides products, variants, catalog queries, carts, inventory reservations, orders, and server-side payment operations. The CMS host remains responsible for shopper and staff identity, routes, storage, and deployment.

TanCommerce is in prerelease. The package is `tancommerce`; optional integrations are separate `@tancommerce/*` packages. This package does not use the WordPress runtime or theme system.

## Start a catalog storefront

Create a local TanStack Start storefront with the published creator:

```bash
pnpm dlx @tancommerce/create@alpha my-store
cd my-store
node scripts/prepare-cms.mjs
pnpm install
pnpm run dev
```

The default template is a catalog demo. It uses local PGlite storage and demo staff authentication. The published creator template pins its own TanCommerce and TanStack CMS versions. Check the generated `package.json`, workspace file, and README when you need to know those exact versions. The generated setup is for local evaluation and needs host-specific authentication, storage, routes, and deployment work before production use.

The creator also accepts `--checkout` for a single-merchant, platform-owned Stripe example:

```bash
pnpm dlx @tancommerce/create@alpha my-store --checkout
```

Follow the generated README and `.env.example`. Keep Stripe credentials and webhook secrets on the server. This starter is an alpha integration example. It does not configure a marketplace, seller payouts, or a production Stripe account.

## Add TanCommerce to an existing CMS app

Use Node.js 22.18 or newer and a compatible TanStack CMS installation. TanCommerce declares `@tanstack/cms-core@0.1.0` as a peer dependency. Install the current prerelease with the explicit `alpha` dist-tag:

```bash
build_dir=$(mktemp -d)
(cd "$build_dir" && npm pack tancommerce@alpha)
tar -xzf "$build_dir"/tancommerce-*.tgz -C "$build_dir"
node "$build_dir/package/scripts/prepare-cms.mjs"
pnpm add @tanstack/cms-core@file:.tanstack-cms/core "$build_dir"/tancommerce-*.tgz
```

Keep the downloaded tarball available for future installs because the dependency points to that file. Installing the same archive used for preparation keeps the core package and CMS revision aligned. The preparation script builds the TanStack CMS source revision used for this TanCommerce release into `.tanstack-cms`. Install other required CMS packages from their corresponding directories there, and configure pnpm overrides so the app uses the same CMS runtime.

Add the commerce definition to the CMS definition:

```ts
// cms.definition.ts
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import { tancommerceDefinition } from "tancommerce/definition";

export const definition = defineCmsDefinition({
  collections: [],
  plugins: [tancommerceDefinition],
});
```

Register the runtime plugin beside your host's existing plugins:

```ts
// cms.config.ts
import { defineCms } from "@tanstack/cms-core";
import { tancommerce } from "tancommerce";
import { definition } from "./cms.definition";

export const cms = defineCms(definition, {
  blockTypes: [],
  plugins: [tancommerce()],
});
```

This registers the catalog. To use carts and checkout, create the definition with `createTancommerceDefinition({ cart: true })` and configure the runtime with a server-side `resolveCartOwner` that returns the shopper identity from trusted host session data.

## Read the catalog

Call catalog APIs from server code, such as a route loader. Queries include published products and their published, active variants:

```ts
import { readCatalog } from "tancommerce/catalog";

const products = await readCatalog();
const matching = await readCatalog({ search: "mug" });
```

Catalog search and filtering operate over the visible catalog. Choose where and how often to query based on the size of your store.

## Checkout requirements

Checkout amounts are calculated on the server. Client-sent prices and totals do not determine what is charged. A hosted store needs storage that supports atomic transactions and collection locks. Use the transaction-capable PostgreSQL adapter for hosted checkout. PGlite is for local development.

The host must provide the shopper session resolver, server-only Stripe credentials, checkout URLs, and the original Stripe webhook request. Use `resolveAdjustments` for host-specific discounts, taxes, destination policies, and shipping rates. The callback's items include the current product's server-derived `taxStatus` (`taxable`, `shipping`, or `none`) and `taxClass` slug, with an empty class representing WooCommerce's standard class. Product variants inherit this metadata from their parent product. These staff-only fields are omitted from public catalog, cart, and quote data, and the quote version changes when they change. Staff manage additional classes in the private `tax_class` collection. A non-empty product class must match a published class, otherwise checkout fails before trusted pricing or payment. The product field remains a slug entry, so staff choose its value from the class catalog. Hosts choose the address basis and validate any shopper-provided destination before using it. TanCommerce does not provide tax registration or advice, live carrier rates, or a hosted application. Keep payment secrets out of CMS documents and browser code.

### Checkout destination

For an address-aware host flow, a shopper can call `tancommerceSetCheckoutDestination` with a country and optional region, postcode, and city, or pass `null` to clear it. The value is stored privately on that shopper's cart and returned only through the owner's cart operations. The callback receives it as `checkoutDestination` so the host can validate it and apply its configured address-basis policy. It contains no tax rates, shipping prices, or payment data. Changing it clears a saved shipping selection and invalidates a quote created for the previous cart revision. The starter includes an optional destination form controlled by `TANCOMMERCE_CHECKOUT_DESTINATION_INPUT=true`; the host still decides whether that location can affect shipping or tax.

### Coupon item limits

Staff can set `limitUsageToItems` on a coupon. Zero means no item limit. Percentage and fixed-product coupons apply their discount to at most that many eligible units in cart order. Fixed-cart discounts ignore the item limit. Core uses the current private rule when it reprices a quote, and a coupon rule change invalidates the reviewed quote. Compatible coupons retain shopper application order in cart state, checkout quotes, host resolver inputs, and order snapshots. An `individualUse` coupon replaces the current cart coupons after validation and prevents a later coupon from stacking. Duplicate codes and incompatible coupon combinations fail without changing the cart. Carts retain `couponCodes` in order and keep `couponCode` as a first-code compatibility field. Quotes and paid-order snapshots retain all validated coupon allocations.

Core calculates multiple coupons using WooCommerce 11.3.2's type priority (`fixed_product`, `percent`, then `fixed_cart`) and ascending item-limit priority. Staff can configure the private `store_settings` record with id `coupon-calculation`, key `coupon_calculation`, and value `independent` or `sequential`. A missing or deleted setting defaults to `independent`, matching WooCommerce's default. Independent mode orders remaining ties by amount ascending and then CMS document ID descending. Sequential mode uses shopper application order for coupons with the same type and item limit, and percentage coupons calculate against the remaining discounted amount. For carts with multiple coupons, each quote and checkout reservation records the applied mode, setting revision, and calculation order. A setting change therefore invalidates a quote reviewed under the previous calculation policy. The setting uses the CMS-native staff-only collection and fields, with no separate admin screen.

Staff can enable or disable coupon codes through the private `store_settings` record with id `coupon-enabled`, key `coupon_enabled`, and value `yes` or `no`. Missing or deleted settings default to `yes`, matching WooCommerce 11.3.2. Disabled coupons cannot be applied or used to price a checkout quote. Shoppers can still remove coupon codes from their cart, and a failed application leaves the cart unchanged. Each priced coupon records the setting revision in its quote and checkout reservation, so a policy change invalidates a reviewed quote. This setting uses the CMS-native staff-only collection and fields, without a separate admin screen. Coupon enablement can be configured in storage, but the starter does not yet provide a merchant-facing control. See the [WooCommerce 11.3.2 coupon setting](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/admin/settings/class-wc-settings-general.php#L1575-L1593) and official [coupon management guide](https://woocommerce.com/document/coupon-management/).

WooCommerce uses its numeric post ID for the final sort tie-break. TanCommerce uses lexicographic CMS document IDs, so that tie can differ when the two orderings diverge. WooCommerce hooks, custom coupon types, sale-item exclusions, full rounding parity, and marketplace coupon allocation remain unsupported. Marketplace checkout with coupons fails closed. See the [WooCommerce 11.3.2 coupon settings](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/admin/settings/class-wc-settings-general.php#L1575-L1612), [coupon ordering source](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/class-wc-cart-totals.php#L2636-L2752), [discount calculation source](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/class-wc-discounts.php#L2769-L2846), and official [coupon management guide](https://woocommerce.com/document/coupon-management/).

### Shipping zones and methods

Hosts can load saved shipping zones with `loadShippingZones()` and select the first matching zone with `resolveShippingZone({ zones, destination })`. Staff configure country, region, or continent locations plus optional postcode rules in the private `shipping_zone` collection. Continent membership and overlap precedence follow WooCommerce 11.3.2's pinned country mapping. Saved private settings are active regardless of editorial publication state; deleted records are ignored. Supported postcode forms are exact values, trailing `*` prefixes, and `...` ranges, including the WooCommerce 11.3.1+ US ZIP+4 behavior. Zones are ordered by their configured `order` and then CMS ID; one zone with no locations acts as the rest-of-world fallback. The resolver requires a valid two-letter destination code and returns only the matched zone ID and name. Core quotes configured fixed flat rates, fixed local-pickup charges, and eligible free-shipping options, then validates the selected method at checkout. The host still chooses and saves the shipping address, and may resolve dynamic rates through its checkout adjustment resolver. Carrier or weight-based rate calculation is not covered by this resolver. The comparison follows the [WooCommerce 11.3.2 zone matcher](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/data-stores/class-wc-shipping-zone-data-store.php#L1662-L1732), [continent mapping](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/i18n/continents.php), [country-to-continent precedence](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/class-wc-countries.php), and [shipping-zone documentation](https://woocommerce.com/document/setting-up-shipping-zones/); the CMS ID tie-break remains a TanCommerce-specific boundary.

After resolving a zone, a server host can call `loadShippingMethodsForZone(zone.id)` to list that zone's enabled saved methods in configured order. The loader excludes deleted, disabled and other-zone methods, returns the method ID/name/type/order, tax status, and supported server-side rate settings. It ignores editorial publication state because these are private operational settings. Checkout quotes list configured flat rates, local-pickup methods, and eligible free-shipping methods in that same order. A non-zero pickup cost is a fixed cart-wide minor-unit amount with a required supported currency. It must match the shopper cart currency, and checkout revalidates the current saved amount and method revision. The host resolver receives the selected pickup method tax status and must return the same configured pickup amount. Shopper quotes expose only the method name and calculated amount, not private cost settings. Free shipping supports no requirement, a minimum amount, a validated free-shipping coupon, either condition, or both. Minimum rules with a non-zero threshold are omitted unless the trusted host resolver supplies the displayed subtotal, discount tax, and tax-inclusion mode. A mismatched threshold currency, unmet requirement, or invalid method configuration fails closed. `tancommerceSetCheckoutShippingMethod` stores the shopper's selected method ID on the private cart after validating that it is enabled in the destination's matched zone. When a saved destination matches a zone with enabled methods, a quote without an owner-saved selection is incomplete, even if a host resolver proposes a default method, and confirmation fails until the shopper chooses one. A destination change clears the selection. Product shipping classes are staff-managed in the private `shipping_class` collection. A variant may override its product's class, otherwise it inherits the product class. Additional tax classes are staff-managed in the private `tax_class` collection. Their non-negative `order` field sets inherited shipping-tax priority, with lower values considered first and names breaking ties. The store-wide shipping policy is a private `store_settings` record with id `shipping-tax-class`, key `shipping_tax_class`, and value `inherit`, `standard`, or `class:<published tax-class slug>`. A missing or deleted setting defaults to `inherit`. The checkout resolver receives the current `shippingTaxClass` policy, and its configuration revision is included in the quote version. A selected shipping method with tax status `none` still requires the host resolver to return zero shipping tax. Product and variant weights are private, validated decimal strings in the store's selected weight unit. A blank variant weight inherits the product weight, while an explicit zero remains zero. The store unit is saved as a private `store_settings` document with id `weight-unit`, key `weight_unit`, and value `kg`, `g`, `lbs`, or `oz`. Stores without this setting default to `lbs`, matching the WooCommerce 11.3.2 US-locale fallback. TanCommerce does not convert existing product values when the store unit changes, and a unit change invalidates the reviewed quote. This uses strings because TanStack CMS currently defaults an optional number field to zero, which cannot distinguish an inherited blank from an explicit zero.

Core applies configured fixed flat-rate class costs once per distinct class or uses the largest present class cost per order, plus the base cost. A separate no-class cost applies once when the cart has unassigned shippable products. Base, class, and no-class rates accept bounded arithmetic with `[qty]`, `[cost]`, `[weight min="…" max="…"]`, and `[fee percent="…" min_fee="…" max_fee="…"]`. The base `[weight]` is the aggregate weight of shippable cart lines. A shipping-class formula sees only the weight in that class. Products without a weight contribute zero, digital products do not contribute, and negative legacy weights are clamped to zero. Limits require non-negative dot-decimal values with `min <= max`. TanCommerce rejects unknown or malformed weight attributes, while WooCommerce ignores unknown weight attributes.

Formula literals and fee attributes accept period and comma decimal separators, while thousands-grouped values are rejected. Formula amounts use store currency units and are converted to minor units for the checkout quote. `[qty]` and `[cost]` use shippable products only, with line costs reduced by coupon allocations. A host-applied discount without per-line allocations makes `[cost]` and `[fee]` rates unavailable for that quote. Expressions use a bounded arithmetic evaluator. Invalid, overflowing, negative, or unsupported results fail closed. Quote options and confirmation use current server-owned assignments and method settings. The trusted checkout adjustment resolver receives server-derived `shippingClassId`, per-item `weight`, and `weightUnit` values for shippable products. Weight values are excluded from shopper cart and quote responses. Weight changes invalidate the reviewed quote. Missing class records and invalid rates fail closed. Flat-rate costs above zero require an explicit supported currency because TanCommerce does not convert currencies. Free methods are checked against their configured conditions during discovery and again after shopper selection. The behavior follows the [WooCommerce 11.3.2 free-shipping method](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/shipping/free-shipping/class-wc-shipping-free-shipping.php) and its [free-shipping coupon flag](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/class-wc-coupon.php); the matching public setup guidance is [WooCommerce free shipping](https://woocommerce.com/document/free-shipping/). Pickup uses only a fixed cart-wide amount. Pickup formulas, a pickup-location or schedule chooser, and a pickup-specific admin screen are not implemented. WooCommerce applies store-base taxes to local pickup by default, regardless of the shopper address. TanCommerce leaves tax destination selection to the host, which must supply the store-address basis to match that default. See the WooCommerce [local pickup guide](https://woocommerce.com/document/local-pickup/) and pinned [11.3.2 method source](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/shipping/local-pickup/class-wc-shipping-local-pickup.php). Carrier and dynamic weight rates require host calculation. The `type: "weight"` shipping method remains host-resolved.

The `lbs` fallback and four supported units follow the [WooCommerce 11.3.2 measurement-setting source](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/admin/settings/class-wc-settings-products.php#L71-L78) and its [US locale defaults](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/i18n/locale-info.php#L3709-L3719). The comparison also follows the [WooCommerce 11.3.2 weight-placeholder implementation](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/src/Internal/Shipping/FlatRate/WeightPlaceholder.php) and its [executable reference tests](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/tests/php/src/Internal/Shipping/FlatRate/WeightPlaceholderTest.php). WooCommerce documents [flat-rate weight formulas](https://woocommerce.com/document/flat-rate-shipping/), [store measurement settings](https://woocommerce.com/document/configuring-woocommerce-settings/products/), and [variation weight inheritance](https://woocommerce.com/document/variable-product/). Shipping classes are documented in the [WooCommerce shipping-class guide](https://woocommerce.com/document/product-shipping-classes/); formula placeholders and fee bounds are described in the [flat-rate guide](https://woocommerce.com/document/flat-rate-shipping/), with evaluation and class-cost behavior in the [WooCommerce 11.3.2 flat-rate source](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/shipping/flat-rate/class-wc-shipping-flat-rate.php#L1046-L1200) and [shipping calculation source](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/shipping/flat-rate/class-wc-shipping-flat-rate.php#L1225-L1329). Carrier quotes, shipping tax, and package splitting remain incomplete. Shipping methods have a staff-only non-negative `order` field; ties sort by CMS ID. WooCommerce loads enabled methods for a matched zone ([11.3.2 source](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/class-wc-shipping.php#L1412-L1420)), backed by per-zone enabled-method and method-order records ([data-store source](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/data-stores/class-wc-shipping-zone-data-store.php#L1493-L1520); [shipping-zone guide](https://woocommerce.com/document/setting-up-shipping-zones/)).

### Tax calculation

`calculateCheckoutTax` composes server-derived line tax profiles, coupon per-line discounts, published tax-rate candidates, a host-selected destination, and shipping tax policy. The checkout resolver receives `coupons` in cart application order and also receives `coupon` when exactly one coupon is applied, preserving the previous single-coupon shape. For multiple coupons, aggregate their discounts and per-line allocations before passing them as the helper's `coupon` input. The starter's `createCmsCheckoutTaxResolver` performs this aggregation. Inside a custom `resolveAdjustments`, pass the server-derived `items` and the aggregate coupon to the helper, load candidates with `loadPublishedTaxRateCandidates`, pass `[...await loadPublishedTaxClassSlugs()]` as `taxClassSlugs`, and use the provided `shippingTaxClass` setting for shipping tax. The host supplies the destination, rate candidates, and product `priceBasis`. Use `priceBasis: "exclusive"` when stored product prices exclude tax. Use `priceBasis: "inclusive"` when stored product prices already include the configured product tax. Coupon allocations reduce the entered product amount before tax is calculated or extracted. Shipping amounts remain tax-exclusive in this helper, matching WooCommerce's default shipping-price behavior. The shipping tax policy accepts no shipping tax, a selected class, or inheritance from cart item classes. A saved method's staff-only `taxStatus` defaults to `taxable` for legacy records and is passed to the resolver as `shippingMethodTaxStatus` for an owner-selected method. The host must use `mode: "none"` when that status is `none`. Core rejects shipping tax breakdowns with nonzero tax for a method set to `none`; when total tax is positive and no breakdown is supplied, it fails closed because the shipping allocation cannot be verified. When a breakdown charges nonzero shipping tax, core requires an applicable class to exist and match the class resolved from the private store policy and server-derived cart items. The status is omitted from shopper method options. Return the helper result's `taxAmount` as the adjustment tax and the full result as `taxBreakdown`. Core verifies line identities, price allocations, rate totals, basis-specific amounts, and aggregate tax against the server-priced cart. For inclusive product prices, the quote does not add product tax a second time. The accepted detail remains in the quote and paid order pricing snapshot. `calculateLineTax`, `calculateRegularLineTax`, and `calculateSingleRateTax` remain available for direct rate arithmetic.

The saved method status follows the WooCommerce 11.3.2 flat-rate [Tax Status setting](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/shipping/flat-rate/includes/settings-flat-rate.php#L31-L38) and its [flat-rate guide](https://woocommerce.com/document/flat-rate-shipping/). The store policy follows the [WooCommerce 11.3.2 tax setting](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/admin/settings/views/settings-tax.php#L49-L59), the tagged [shipping-class resolution](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/class-wc-tax.php#L584-L630), and the public [tax setup guide](https://woocommerce.com/document/setting-up-taxes-in-woocommerce/). The tagged runtime orders additional classes by name, while the public guide describes a configurable list priority. TanCommerce's explicit `tax_class.order` field follows that documented ordering control and provides a stable staff-managed priority. This is an extension to the pinned implementation detail. TanStack CMS renders these settings from its native collection and field definitions, following the [collections and fields API](https://github.com/TanStack/cms/blob/main/docs/schema/collections-and-fields.md); no separate admin screen is added.

This checkout slice retains the line and rate breakdown for quote and paid-order inspection, but tax refund allocation and reporting are not implemented. Inclusive product tax with marketplace allocation is rejected until seller allocation accounts for embedded tax. VAT exemption, base-price adjustment when the destination rate differs from the entered price basis, jurisdictional registration rules, automatic address selection, tax rounding settings by currency, automatic tax services, and non-default inclusive shipping costs remain unsupported. Use only rates and destinations selected by the trusted host policy. This arithmetic support does not establish jurisdictional or legal tax correctness.

## Optional packages

- [`@tancommerce/create`](https://github.com/TanCommerce/tancommerce/tree/main/packages/create) scaffolds a catalog storefront or checkout example.
- [`@tancommerce/min-max-quantity`](https://github.com/TanCommerce/tancommerce/tree/main/packages/min-max-quantity) adds optional product and variant quantity rules. Install compatible `@alpha` versions of the core and extension.
- [Paystack](https://github.com/TanCommerce/tancommerce/tree/main/packages/paystack) and [Flutterwave](https://github.com/TanCommerce/tancommerce/tree/main/packages/flutterwave) adapters have provider-specific configuration and verification requirements. See their guides before enabling them.

TanCommerce owns commerce rules and server-side checkout behavior. The host owns authentication, storage provisioning, route placement, and deployment. For CMS-native integration examples, see the [TanStack CMS ecommerce starter](https://github.com/TanStack/cms/tree/main/starters/ecommerce-storefront) and [CMS architecture seams](https://github.com/TanStack/cms/blob/main/docs/architecture/seams.md).

## Versions and releases

Use `tancommerce@alpha` to install the current prerelease. The npm `latest` dist-tag can point to any published version, including a prerelease, but this project currently manages it separately. Untagged installs follow `latest`, so use the explicit tag when you want the prerelease channel. Install matching core and extension versions.

See the [changelog](https://github.com/TanCommerce/tancommerce/blob/main/packages/core/CHANGELOG.md) for release-specific capabilities and migration notes. The [repository](https://github.com/TanCommerce/tancommerce) contains source, examples, and issue tracking.

For detailed workspace API and marketplace guidance, see the [commerce reference](https://github.com/TanCommerce/tancommerce/blob/main/docs/commerce-reference.md). Check release notes before relying on workspace behavior in a published package.
