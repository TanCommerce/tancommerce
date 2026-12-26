# Relay, Fez Delivery and shipping parity

DashCommerce ships merchant-defined delivery zones, flat rates, free shipping, local pickup and a base-plus-weight method. Its extension interface supports live rates for provider-owned lines and combines packages across providers or merchant shipping. Printify is used as an example extension. [DashCommerce shipping calculation](https://github.com/emdashCommerce/dashcommerce/blob/9ac5eb33160aa713e1402b03d6b9d6961c0910c1/packages/core/src/shipping/calculate.ts) · [Live rate contract](https://github.com/emdashCommerce/dashcommerce/blob/9ac5eb33160aa713e1402b03d6b9d6961c0910c1/docs/specs/shipping-rate-providers.md)

| Capability                                          | TanCommerce implementation                                                                                                                                                                                                                                                                                                |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Zones, flat rate, product classes and free shipping | Existing first-matching-zone delivery, percentage/class formulas and coupon-based eligibility.                                                                                                                                                                                                                            |
| Standalone weight method                            | A private shipping method of type `weight` can specify a `weightRate` with `currency`, `baseMinor` and `perGramMinor`. TanCommerce converts the store weight unit, rounds the incremental amount to minor units, and recalculates before confirming.                                                                      |
| Local pickup                                        | Optional location, instructions and opening hours are shown at checkout and stored with the order. Merchants can opt a pickup method into broader matching zones, while ordinary delivery follows the primary zone.                                                                                                       |
| Live service discovery                              | Hosts bind named services to private CMS `weight` methods without a built-in `weightRate`. Only enabled methods in the shopper's destination zone receive quotes. Checkout validates the chosen rate and the package breakdown, including same-price changes, before confirming.                                          |
| Mixed packages                                      | A service can contain Relay, Fez and merchant packages. All shippable lines must belong to exactly one package. A service becomes unavailable if any package is unassigned, duplicated or fails to quote. The merchant explicitly defines the service combinations offered at checkout.                                   |
| Booking and tracking                                | Authorized staff can book a package from a paid order and refresh tracking in Orders. TanCommerce records a claim before dispatch, uses a deterministic reference, and reconciles uncertain bookings without sending a second create request. Owner-scoped order history and guest order recovery display saved tracking. |

## Connect a host

Use the server exports from `tancommerce/shipping-providers`. Set up the shipping zones and method IDs in the CMS, then pass the composed resolver as `stripeCheckout.resolveAdjustments` in core or `resolveCheckoutAdjustments` in `createStorefrontCms`. The host pricing callback receives the selected delivery amount and calculates tax and discounts under the store's policy. Keep existing pricing for configured merchant methods. The resolver input supplies `configuredShippingAmount` for a selected built-in weight or pickup method. [Checkout adjustment contract](../core-usage-reference.md)

For each service, partition the server-derived shippable line IDs with `planShippingPackages` or your own host policy. The helper assigns the first claiming rule and sends remaining lines to the configured merchant package. Use `createChowdeckRelayShippingPackage` for the Relay subset and `createFezDeliveryShippingPackage` for the Fez subset. A merchant package supplies its own server-side quote function with a stable revision. Give every package a stable ID, including when multiple packages use the same carrier. Relay needs a validated full address or coordinates for origin and destination. Fez needs a Nigerian state mapping, a pickup configuration, and shippable catalog weights. The Fez package factory converts to kilograms and quotes the same whole-kilogram parcel weight accepted at booking. These clients support NGN.

Set `orderShipping` in core or in `createStorefrontCms`. Its authorization callback must verify staff access to the specific order. Its package callback receives the accepted package ID, carrier, amount, currency and private order document. The carrier returned from that callback must match the carrier in the accepted order snapshot. Load address and contact details from the host's private order-bound fulfillment record and resolve the same package policy used at checkout. TanCommerce's built-in destination form provides country, region, postcode and city. The host must collect and retain the additional street address or coordinates, recipient name and phone. Keep these records out of public CMS collections. Use `createChowdeckRelayPaidPackage` or `createFezDeliveryPaidPackage` to re-quote and compare with the accepted package amount before booking. Merchant packages can be fulfilled through the host's ordinary operations.

Chowdeck Relay requires an account API key. Its delivery fee ID is fetched fresh and used server-side for booking. Fez requires an HTTPS API base, organization secret, and a callback for the account's current bearer token. Its sandbox API base is `https://apisandbox.fezdelivery.co/v1`. Use the sandbox accounts and provider-supplied pickup details for acceptance. [Relay delivery guide](https://chowdeck-api.readme.io/docs/creating-a-delivery) · [Fez sandbox setup](https://fez-delivery-co.gitbook.io/fezcorporate-api-docs) · [Fez quote](https://fez-delivery-co.gitbook.io/fezcorporate-api-docs/api-endpoints/orders/fetch-delivery-cost) · [Fez booking](https://fez-delivery-co.gitbook.io/fezcorporate-api-docs/api-endpoints/orders/create) · [Fez tracking](https://fez-delivery-co.gitbook.io/fezcorporate-api-docs/api-endpoints/orders/track)

A host can compose both providers into a single saved checkout method. In this example, the host supplies `relayOptions`, `fezOptions`, validated address lookup, package eligibility, and the existing tax and discount callback.

```ts
import {
  createChowdeckRelayShippingPackage,
  createFezDeliveryShippingPackage,
  createShippingCheckoutResolver,
  planShippingPackages,
} from "tancommerce/shipping-providers";

const resolveCheckoutAdjustments = createShippingCheckoutResolver({
  services: [
    {
      methodId: "nigeria-combined",
      packages: ({ items }) =>
        planShippingPackages(
          items,
          [
            {
              claims: (item) => item.shippingClassId === "relay-local",
              createPackage: (variantIds) =>
                createChowdeckRelayShippingPackage(relayOptions, {
                  id: "relay-local",
                  variantIds,
                  origin: relayPickupAddress,
                  destination: ({ request }) => loadVerifiedDropOff(request),
                }),
            },
            {
              claims: (item) => item.shippingClassId === "fez-domestic",
              createPackage: (variantIds) =>
                createFezDeliveryShippingPackage(fezOptions, {
                  id: "fez-domestic",
                  variantIds,
                  destinationState: mapFezState,
                }),
            },
          ],
          createMerchantPackage,
        ),
    },
  ],
  price: priceWithStoreTaxAndDiscountPolicy,
});
```

## Automatic tracking and marketplace orders

Configure separate secrets in `shipmentWebhookSecrets` on the starter. The POST routes are `/api/shipping/webhook/chowdeck-relay` and `/api/shipping/webhook/fez-delivery`. Relay uses the signature over the raw body. Fez uses the signed order reference, status and timestamp with a five-minute acceptance window. The webhook only locates an existing carrier shipment and retrieves current status from the configured account. It does not book delivery or use the callback's status as the saved status. Relay can reconcile through the booking reference. Fez callbacks use the Fez order number, so an ambiguous Fez booking still needs waybill reconciliation before automatic tracking can locate it. [Relay signing](https://chowdeck-api.readme.io/docs/overview) · [Fez callback](https://fez-delivery-co.gitbook.io/fezcorporate-api-docs/api-endpoints/webhook/order-webhook-request)

For marketplace orders, configure the additional `orderShipping.authorizeMarketplace` grant for platform staff. Checkout package rules and private order-bound delivery records remain host-owned. The platform may book and refresh accepted packages on settled orders. Seller self-service and seller-specific carrier accounts require seller-bound package ownership and credentials.

## Acceptance boundaries

Local HTTP fixtures cover quote, booking, reference lookup and tracking. Checkout and order fixtures verify fresh review after a changed offer and concurrent booking claims. Account-backed quote acceptance, booking, wallet behavior, tracking and live delivery require sandbox credentials. Staff can refresh tracking manually in addition to the webhook routes. Implicit generation of every possible service combination, seller self-service, scheduled pickup appointment capacity, Fez international services and lockers remain separate work.
