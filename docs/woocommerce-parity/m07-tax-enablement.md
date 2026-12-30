# M07 store tax enablement

The [WooCommerce 11.4.1 tax setup guide](https://woocommerce.com/document/setting-up-taxes-in-woocommerce/)
and [pinned store-wide switch](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/includes/wc-conditional-functions.php#L420-L428)
were checked on 2026-12-30. Woo checks `woocommerce_calc_taxes` and allows a
WordPress filter. TanCommerce uses the private CMS setting `tax_enabled`.

## Behavior and ownership

Authorized staff can change the switch in the starter tax settings screen.
The shared settings operation checks CMS access, locks the settings collection
and rejects stale revisions. Existing stores without the setting retain their
previous enabled behavior. Invalid values fail closed.

When disabled, the starter preserves entered product prices, omits tax suffixes
and does not require a tax location or tax-rate lookup. Shipping and coupon
pricing still apply. The checkout quote rejects tax returned by custom
adjustment resolvers and skips Stripe Tax calculation. A changed switch
invalidates earlier quote and coupon versions. A base address is required when
enabling a store-location policy.

Hosts with custom catalog presentation or pricing must honor the shared policy
and the entered-price behavior. External tax services, legal registration,
jurisdiction-specific obligations and historical order adjustments remain
outside this switch. Previously recorded orders are unchanged.

## Verification

Local CMS tests cover authorized changes, denied and stale writes, invalid
settings, disabled inclusive prices, shipping, coupon version changes, display
and custom resolver rejection. Independent host and released-artifact checks
remain open. This change does not establish full tax parity.
