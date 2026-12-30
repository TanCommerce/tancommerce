# Download access after an attributed partial refund

WooCommerce 11.4.1's [order download listing](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/includes/class-wc-order.php#L1826-L1868)
omits items whose full quantity was refunded. Its [download permission
check](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/includes/class-wc-order.php#L1760-L1773)
also depends on order status and the store setting for access after payment.
The [download guide](https://woocommerce.com/document/digital-downloadable-product-handling/)
describes the merchant and shopper workflow.

TanCommerce permits unaffected downloads on a partially refunded order only
when the complete recorded ledger reconciles to the order currency and refund
total. A fully refunded variant is removed from shopper access and remains
visible to authorized staff as unavailable. A partially refunded quantity
retains its existing grant and limit. Shipping-only and fee-only refunds do
not remove product access. Download counts and expiry are unchanged.

Amount-only, inconsistent, pending or unknown refunds cannot establish
attribution and deny access on a partially refunded order. A prepared download
is checked again when consumed. Full refunds and cancellations still deny access.
The host remains responsible for private file delivery and identity.

The [policy tests](../../packages/core/tests/download-refund-policy.test.ts)
cover reconciliation, quantity and provider status. The
[checkout integration test](../../packages/core/tests/digital-download.test.ts)
captures a local Stripe fixture checkout and exercises access after a
simulated recorded refund, including foreign ownership and a prepared
download. Real provider refund readback, independent host verification,
released artifacts and broader marketplace behavior remain open.
