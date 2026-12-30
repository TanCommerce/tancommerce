# POS shopper-specific coupons

The [WooCommerce coupon management guide](https://woocommerce.com/document/coupon-management/)
describes usage limits per user and allowed billing emails. The
[mobile POS guide](https://woocommerce.com/document/woo-mobile-app-point-of-sale-mode/#checking-out)
is the in-person checkout reference. Comparison target WooCommerce 11.4.1,
reviewed 2026-12-30. This is bounded local evidence for POS-02.

A host may provide `pointOfSale.resolveCouponShopper`. A quote and cash sale
can then include an opaque `shopperReference` alongside coupon codes. The host
must verify the reference for the staff member and location, return the stable
owner used by online cart ownership, and supply a verified billing email for
email-restricted coupons. The `coupon_shopper` staff action must be authorized.
The receipt email is never used as shopper identity. Hosts must enforce their
own identity verification and access policy. The resolver receives the checkout
transaction when available so host identity evidence can be read consistently.

Confirmation re-resolves identity and binds the resulting owner and email to
the reviewed quote. Coupon usage is recorded under the online shopper key and
checked under the shared coupon lock. A matching cash retry returns the original
order. Substituting the reference under the same request ID is rejected.
References and verified emails are not returned in the quote or written to the
order by this integration. The hashed shopper key is retained on the checkout
attempt for usage accounting.

Without a verified reference, shopper-restricted coupons fail closed. A missing
resolver, unauthorized action, invalid reference, mismatched email, exhausted
limit or changed quote cannot complete a sale. Unrestricted coupons continue to
work without a shopper reference.

The CMS integration tests in `packages/core/tests/pos-coupon-identity.test.ts`
exercise these cases and shared online usage. Independent host identity proof,
released-consumer verification and device verification remain open.
