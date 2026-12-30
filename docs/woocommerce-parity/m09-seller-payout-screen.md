# Seller payout observations

The [Product Vendors guide](https://woocommerce.com/document/product-vendors/)
and [vendor reporting guide](https://woocommerce.com/document/productvendors-faq/)
describe vendor-scoped commission and payout visibility. The starter now exposes
read-only Stripe connected-account payout observations at `/seller/payouts`.
The [Stripe payout list API](https://docs.stripe.com/api/payouts/list) is the
provider reference. The guides were reviewed on 2026-12-30.

Configure `marketplaceSellerView.resolveSellerId` and `resolvePayoutAccess` on
the host. Resolve the seller and marketplace from authenticated host state.
The core operation verifies the stored recipient association, queries Stripe
with the configured platform key and connected account, and rechecks access
after the provider response. The route accepts only a pagination cursor.
Missing configuration, denied access and provider failures show an unavailable
state. The screen exposes no bank details.

Payout status describes the connected account's payout. It does not establish
that a particular order transfer reached a bank account. The view cannot
schedule payouts, reverse transfers or recover seller funds. Paystack and
Flutterwave payout views require separate provider contracts.

The [core transport tests](../../packages/core/tests/marketplace-transport-parity.test.ts)
cover seller authorization and redaction against Stripe fixtures. The
[starter screen tests](../../packages/starter/tests/seller-payouts-screen.test.ts)
cover status rendering, pagination and unavailable access. The [local CMS host check](../../packages/starter/scripts/verify-seller-payouts-host.mjs)
exercises authenticated HTTP access, spoofed input rejection, provider fixture
redaction and revocation during the provider read. A deployed host and real
connected-account payout remain separate verification gates.
