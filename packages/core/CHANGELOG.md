# tancommerce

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
