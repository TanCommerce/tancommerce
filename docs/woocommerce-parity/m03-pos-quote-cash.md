# POS quotes and cash sales

The [WooCommerce POS overview](https://woocommerce.com/woocommerce-pos/) and
[mobile POS guide](https://woocommerce.com/document/woo-mobile-app-point-of-sale-mode/#checking-out)
are the reference for POS-02–POS-04. These rows inherit the 11.3.2 comparison
record in the 11.4.1 inventory. The guide describes the shopper and cashier
outcomes, including cash and card tender.

## Supported local behavior

A host can opt into `pointOfSale` on a single-store checkout. Supply a
`resolveLocation` function that authorizes the CMS staff session for the
requested location and returns its server-owned checkout destination, and a
`resolveAdjustments` function that computes the store's applicable tax and
adjustments. Return null for an unauthorized location or unavailable pricing.
The host must also supply `resolveCashCurrency` for the location and country.
The host owns location authorization, cash currency and tax policy. Do not accept a destination
or prices from the cashier client. Marketplace checkout cannot enable this mode.

`tancommerceQuotePosCart` accepts a location, variant selections and optional
coupon codes. It reuses checkout pricing and rechecks product eligibility.
`tancommerceCompletePosCashSale` accepts the same selections, the reviewed
quote version, a UUID request ID and cash received in minor currency units.
The server reprices, checks available shared inventory and records the cash
receipt, change, cashier, location and POS channel. The order and inventory
movement are committed with the checkout attempt. A matching retry returns the
same order; changed input or cash with the same request ID is rejected.

The operations require a CMS staff session with catalog read access and host
location authorization. Unpublished, hidden, downloadable and
unsupported product types are rejected. Simple virtual products and virtual
variations without download files are supported. Shopper-specific coupons require a
[host-verified shopper identity](./m03-pos-coupon-identity.md). Coupon usage is checked
under a shared checkout lock. No backordered POS sale is accepted.

## Verification and limits

Run `vp test --maxWorkers=2 packages/core/tests/pos-quote.test.ts` and
`packages/core/tests/pos-catalog.test.ts`. The tests cover server pricing,
location and staff access, forged fields, hidden products, unavailable tax,
stale quotes, insufficient cash, coupon restrictions, retry identity and
competition with an online stock reservation. The fixture uses local storage
and a host tax resolver; it does not verify a physical till or a production host.

[Custom amounts](./m03-pos-custom-amounts.md) have bounded local evidence. Card readers, provider and regional support, unknown card
outcomes, receipt delivery and printing, granular cashier permissions,
location-specific stock and offline operation remain open. Location currently
attributes the sale and supplies the tax destination; it does not partition stock.
Released-consumer and independent host verification remain required for parity.
