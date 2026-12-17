# tancommerce

## 0.1.0-alpha.13

### Minor Changes

- bf223d4: Add variant sale prices with store-timezone-aware schedules and server-side catalog and checkout repricing.

### Patch Changes

- ccc2c42: Align coupon expiry checks with WooCommerce's second-level timestamp boundary.
- 04f9036: Add a targeted public product lookup so storefronts can load product and cart details without reading the entire catalog.

## 0.1.0-alpha.12

### Minor Changes

- 5f3c242: Add a private store setting to enable or disable coupon codes.
- b767463: Support private WooCommerce-compatible allowed billing emails on coupons and reject mismatches before hosted checkout starts.
- 3eb719a: Add configured fixed-cost local pickup methods to checkout quotes.
- 710351b: Include eligible free-shipping methods in server-priced checkout quote discovery.
- 50a6bef: Load the store shipping-tax class policy from private CMS settings and pass it to checkout pricing with quote invalidation when that policy changes.
- 449f8c3: Support WooCommerce-compatible item limits for percentage and fixed-product coupons.
- 6539e02: Support private shipping-method tax status in trusted checkout pricing.
- da234d0: Support private independent and sequential coupon calculation policies with WooCommerce-compatible ordering.
- 12ef781: Reject checkout tax breakdowns that charge shipping tax under a class different from the server-resolved store policy or when no inherited class applies.

### Patch Changes

- f10a51e: Support continent-based shipping zone locations using the WooCommerce 11.3.2 country mapping.
- c3e66f9: Apply the upstream CMS content theme fix while it is under review.
- 4d3967d: Support ordered coupon stacking and WooCommerce-style individual-use coupons.
- 6ca6506: Support private product weights and flat-rate weight formulas.
- 4be990d: Match WooCommerce 11.3.2 percentage coupon remainder rounding and price-ordered discount allocation.

## 0.1.0-alpha.11

### Patch Changes

- 2b9d933: Improve package README navigation and clarify installation and configuration guidance.

## 0.1.0-alpha.10

### Minor Changes

- ef4843e: Support bounded WooCommerce-style quantity, merchandise-cost, and percentage flat-rate formulas in saved shipping methods, with server-derived checkout evaluation and explicit unsupported outcomes.

### Patch Changes

- 6f95e23: Accept WooCommerce comma decimal separators in flat-rate cost formulas.

### Patch Changes

- 6f95e23: Accept WooCommerce comma decimal separators in flat-rate cost formulas.
- a08ce6a: Fix the existing-host installation command in the package README.

## 0.1.0-alpha.9

### Minor Changes

- 3906e12: Add private CMS shipping-zone locations and a server-side country, region, and postcode resolver.
- 5a4a838: Add product and variant shipping-class assignment and reprice fixed flat rates by distinct class.
- 5488c39: Compose tax-inclusive product prices in checkout quotes while keeping included tax out of the charge twice.
- 96f8145: Compose validated coupon discounts, matched tax rates, product tax status, and shipping tax into a line-level checkout tax result for exclusive-price checkouts.
- d79d70e: Persist validated checkout tax allocations by line and rate in the accepted quote and paid order pricing snapshot.
- bfb5147: Persist owner-scoped shipping method selection and revalidate destination and configured flat-rate pricing before checkout.

### Patch Changes

- 7c2819c: Add saved flat-rate shipping costs with explicit currency and validate the selected amount against its enabled method and destination zone during checkout.
- c5f8dd6: Load enabled saved shipping methods for a resolved zone in configured order.
- b27aa34: Load saved private shipping-zone settings regardless of editorial publication state.
- 179d339: Add a private, owner-scoped checkout destination to shopper carts and expose it to trusted checkout adjustment resolvers.

## 0.1.0-alpha.8

### Minor Changes

- dcda2a0: Expose validated, server-derived product tax status and class to trusted checkout adjustment callbacks.
- 0eb4df4: Add a staff-managed additional tax-class catalog and reject checkout products that reference an unconfigured class.

### Patch Changes

- 62265b0: Improve npm-facing package descriptions and setup guidance.

## 0.1.0-alpha.7

### Patch Changes

- a262c40: Add destination-based tax rate selection for already-loaded trusted rate candidates.
- fe6fe27: Persist validated tax-class, location, priority, compounding, and shipping eligibility fields for tax-rate configuration.
- a85d374: Load validated published CMS tax-rate records into destination matcher candidates.

## 0.1.0-alpha.6

### Minor Changes

- 59e4b36: Publish the experimental multi-vendor payment APIs in a compatible alpha set. Marketplace payment and seller capabilities remain gated by account-specific provider evidence.

### Patch Changes

- 313538c: Add a single-rate tax arithmetic helper for line prices in integer minor units.
- f27ecda: Add inclusive and exclusive arithmetic for multiple regular tax rates on one line.
- abe9de3: Run payment event, inventory, marketplace refund, fulfillment, and seller transfer race checks against PostgreSQL in CI.
- 903294d: Add inclusive and exclusive line arithmetic for ordered regular and compound tax rates.

## 0.1.0-alpha.5

### Minor Changes

- ac0dd91: Enforce global and per-shopper coupon usage limits across active checkout holds and paid orders.
- 1190722: Validate zero-amount free-shipping coupons and configured free-method requirements during checkout quote and confirmation.

## 0.1.0-alpha.4

### Minor Changes

- 7d5ae81: Add inclusive coupon spend limits against the current merchandise subtotal.
- 50bd4b9: Add published product tag listing and catalog filtering.
- 17ad136: Add safe external product catalog actions and prevent local checkout of external items.
- b38dd97: Add an ordered grouped-product catalog projection and prevent grouped parent variants from being purchased.
- de458dd: Redact raw variant fields from generic public CMS reads; use the catalog projection for shopper-visible variant data. Published variant IDs remain visible under the pinned CMS public-read behavior.
  
  Update the quantity-rule extension to resolve public variants safely when raw fields are protected. The core and extension releases must be coordinated for stores using the public quantity-rule operation.
- 7bd21fd: Add private percent, fixed-product, and fixed-cart coupons to the checkout quote flow, with server-side validation, order pricing snapshots, and starter review controls.
- 35c8a1c: Add product and category targeting to checkout coupons and align fixed-cart allocation with WooCommerce's per-quantity distribution.

### Patch Changes

- 8feedbe: Internal cleanup for CMS-aligned hygiene gates and pre-push intensity; no intentional public API change.

## 0.1.0-alpha.3

### Minor Changes

- 27ed4ab: Add CMS product categories and public catalog category filtering, including published descendants.
- 601ae80: Add stable title ordering and pagination for the public catalog.
- fa375bc: Add published catalog search by product title, description, and active variant SKU, and expose it in generated storefronts.

## 0.1.0-alpha.2

### Minor Changes

- a38980c: Add server-priced multi-seller checkout, provider-scoped payment operations, seller onboarding,
  fulfillment payouts, refund coordination, and recovery workflows. Keep Paystack split and Flutterwave
  v4 transfer capabilities gated on verified provider account evidence.

## 0.1.0-alpha.1

### Minor Changes

- dd1949c: Add optional product and variant quantity rules, with checkout validation and
  transaction coordination for concurrent rule changes.
- c7094f3: Add private shopper carts, server-priced Stripe checkout, stock reservations,
  payment settlement and recovery. Support variants with untracked inventory and
  an explicit availability status.
