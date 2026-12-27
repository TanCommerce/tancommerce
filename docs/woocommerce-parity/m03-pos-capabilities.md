# POS availability and currency

The [WooCommerce mobile POS requirements](https://woocommerce.com/document/woo-mobile-app-point-of-sale-mode/#requirements)
and [POS overview](https://woocommerce.com/woocommerce-pos/) are the inherited
11.3.2 references for POS-07 in the 11.4.1 inventory.

Configure `pointOfSale.resolveCashCurrency` with a server-owned policy that
returns the supported cash currency for the authorized location and country,
or null when cash is unavailable. The host owns the location and currency
policy. The server checks the selling-country settings and rejects a cart
whose catalog currency differs from the configured cash currency at quote and
completion. No conversion is performed.

`tancommerceGetPosCapabilities` returns the authorized location country,
cash currency, online-only requirement, unsupported card tender and
host-managed printing. Card readers and offline sales are unsupported.
The host must not present a card payment option or claim a sale completed
while disconnected. A successful capability response does not guarantee
availability of a particular cart, tax resolver or physical printer.

Run `vp test --maxWorkers=2 packages/core/tests/pos-capabilities.test.ts`.
The tests cover staff/location denial, explicit card rejection, missing cash
policy and currency changes before completion. A device, country and provider
support matrix requires independent host and device verification.
