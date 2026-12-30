# M09 fixed vendor commissions

The [Product Vendors guide](https://woocommerce.com/document/product-vendors/)
documents fixed amounts and percentages for vendor commissions, with product
and vendor settings overriding the store default. The [extension listing](https://woocommerce.com/products/product-vendors/)
and guide were reviewed on 2026-12-30. The licensed reference behavior for
quantity, tax, discounts and rounding has not been independently verified.

## Contract

TanCommerce supports fixed vendor earnings per purchased unit at store, seller
and product level. Supply `{ currency, amount }` in integer minor units.
The existing basis-point fields represent the platform's share. A host
migrating a vendor percentage must convert it to the platform percentage.
A product fixed override or percentage takes precedence over seller policy,
which takes precedence over the store default. A fixed amount of zero is an
explicit override. A seller can have one override type at a time.

The checkout currency must match the fixed amount's currency. The vendor
receives at most the commission basis for each unit. That basis excludes
seller-funded discounts and inclusive tax adjustments. Platform-funded discounts
remain the platform's responsibility. The accepted allocation freezes the
fixed amount and computed commission for partial and full refunds.

The staff policy screen supports a fixed store default. Authorized staff can
set a seller override with `tancommerceSetMarketplaceSeller`. The host supplies
product overrides in its trusted marketplace resolver. Shopper input cannot
set any commission. To switch a stored fixed store policy back to percentage,
send `defaultVendorFixedCommission: null`. To clear a seller override, send
`vendorFixedCommissionOverride: null` or set the percentage override.

## Verification

Allocation, governance, registered CMS checkout and refund tests cover mixed
rates, explicit zero, currency mismatch, policy revisions and partial recovery.
The starter policy screen test covers fixed-policy submission. Independent
licensed-reference comparison and provider/host verification remain open.
This increment does not implement manual commission adjustments or establish
Product Vendors extension parity.
