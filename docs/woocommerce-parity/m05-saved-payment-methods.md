# M05 — Saved payment methods

## Frozen comparison

- **WooCommerce reference:** core 11.3.2, tag `aada54f1a9169e352e1bb32be99a5949dbafe6d7`; source observed 2026-12-12, baseline approved 2026-12-14.
- **Reference behavior:** Store API returns saved methods only for a logged-in customer, filters out methods whose gateway is disabled, and retains a default method from the customer's saved-method records. See [`PaymentUtils::get_saved_payment_methods`](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/src/StoreApi/Utilities/PaymentUtils.php#L494-L553).
- **Provider reference checked:** Stripe's current existing-customer guide checked 2026-12-20. Checkout accepts an existing Customer, shows up to 50 saved cards, and by default shows methods with `allow_redisplay=always`. Apple Pay and Google Pay are not reusable saved options in a Checkout Session. See [Stripe payments for existing customers](https://docs.stripe.com/payments/existing-customers?platform=web&ui=stripe-hosted).

## Boundary and behavior

`tancommerce` owns the server-side Stripe Checkout binding. The host owns shopper authentication and maps its stable `resolveCartOwner` identity to a Stripe Customer through optional `stripeCheckout.resolveStripeCustomerId`. The callback receives the current request and resolved owner; it must derive the Customer ID from that verified identity and the same Stripe account configured by the host. It returns `null` for guests and shoppers with no associated Customer. `@tancommerce/create` exposes this callback through optional `createStorefrontCms` configuration. The starter also accepts a host `resolveShopperOwner` callback for stable account identity, while its default remains a signed browser session; owner-to-Customer mapping and authentication remain host responsibilities. Stripe owns token storage and hosted selection. TanCommerce does not store card numbers, accept a Customer ID from the browser, or use saved-method IDs from another provider.

On single-store checkout with a resolved Customer, core sends that Customer ID to Stripe Checkout and asks Stripe to use only saved methods whose redisplay consent is `always`. An absent mapping retains the normal email-prefill flow. Marketplace checkout does not call the resolver or bind a Customer. Paystack, Flutterwave, and other providers have no saved-method contract in this slice and remain unsupported for this capability.

## Acceptance and evidence

| Scenario                                                                              | Expected result                                                                                                   | Evidence state                                                                                               |
| ------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Host resolves the authenticated shopper to its Stripe Customer                        | Stripe Session is created with that Customer; Checkout may show that Customer's redisplayable saved cards.        | **Specified / implemented / locally verified** with the Stripe HTTP fixture.                                 |
| Shopper retries the same checkout after mapping remains stable                        | The original Session and Customer association are reused under the same idempotency key.                          | **Specified / implemented / locally verified**.                                                              |
| Host mapping changes during a pending checkout                                        | Retry fails with a conflict before another Stripe request.                                                        | **Specified / implemented / locally verified**.                                                              |
| Shopper sends a Customer ID or uses another shopper's checkout ID                     | Strict input validation rejects the supplied ID; owner-scoped checkout rejects the foreign checkout.              | **Specified / implemented / locally verified**.                                                              |
| Marketplace checkout starts while the single-store resolver is configured             | Resolver is not called and no Stripe Customer is attached.                                                        | **Specified / implemented / locally verified**.                                                              |
| Host returns `null`                                                                   | Checkout uses its normal customer-email path and no saved card is attached.                                       | **Specified / implemented / locally verified** by the existing email-prefill test.                           |
| Starter host passes the resolver to core                                              | The callback receives the request and verified owner; Stripe Checkout receives the Customer and redisplay filter. | **Specified / implemented / locally verified** by `packages/starter/tests/checkout-cancellation.test.ts`.    |
| Starter host resolves an authenticated shopper owner for checkout                     | The stable host owner is used by checkout; the resolver is not replaced with the guest-cookie owner.              | **Specified / implemented / locally verified** by `packages/starter/tests/shopper-account-identity.test.ts`. |
| Configured Stripe test account contains saved methods with different redisplay states | The real hosted page offers only the methods permitted by the configured `allow_redisplay` filter.                | **Provider/host verified: pending**. No provider-account observation is claimed.                             |
| Paystack, Flutterwave, or marketplace payment                                         | Saved-method support is reported as outside this implementation; no equivalent capability is inferred.            | **Unsupported in this slice**.                                                                               |

The local evidence is `packages/core/tests/checkout-payment.test.ts` and
`packages/core/tests/marketplace-stripe-destinations.test.ts`. It verifies request construction,
owner binding, retry stability, and marketplace exclusion with a local Stripe HTTP fixture. It does
not prove what a real Stripe account displays. Released behavior remains unverified until the
feature is present in an installed artifact and a representative host and Stripe test account pass
the provider scenario above.

## Claim limitations

- Hosts must maintain the owner-to-Customer mapping and return only IDs belonging to the configured account.
- Only existing Stripe Customer v1 cards with `allow_redisplay=always` are covered. Customer Accounts v2, new-card saving, removal, and account management UI are not covered.
- A direct Stripe test request or a fixture is not proof of a TanCommerce checkout or provider-host acceptance.
- This row alone does not establish PAY-19 or M05 completion, and it is not a WooCommerce core parity claim.
