# tancommerce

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
