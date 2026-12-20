# M06 — Host-resolved shopper identity

## Frozen comparison

- **WooCommerce reference:** core 11.3.2, tag `aada54f1a9169e352e1bb32be99a5949dbafe6d7`; source observed 2026-12-12, baseline approved 2026-12-14.
- **Capability:** customer account identity and access to the shopper's own orders and downloads ([My Account](https://woocommerce.com/document/woocommerce-account-pages/)); roadmap row ORD-011.

## Boundary

The host authenticates shoppers and supplies `resolveShopperOwner` when creating the starter CMS. It maps the current request to a stable opaque owner string. The starter uses that resolver for checkout, owner-scoped order history, and private download delivery. A `null` result keeps the existing signed guest-cookie flow available. A resolver error fails closed for the protected request. CMS staff authentication remains separate from shopper identity.

The resolver should return the same non-empty owner for the same account across sessions. It should use a host-controlled opaque identifier, not an email, browser supplied owner, or CMS staff identity. Hosts still own login, account recovery, profile data, and saved address management. This slice does not add an account sign-in flow.

## Acceptance evidence

| Scenario                                                                                | Expected result                                                                                                      | Evidence state                                                                                            |
| --------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Authenticated shopper starts checkout in one session and opens order history in another | The host resolver maps both requests to the same owner and the shopper sees the order.                               | Specified / implemented / locally verified in `packages/starter/tests/shopper-account-identity.test.ts`.  |
| Shopper B requests shopper A's order                                                    | The owner-scoped read returns the same not-found outcome as an unavailable order; no foreign order data is returned. | Specified / implemented / locally verified in `packages/starter/tests/shopper-account-identity.test.ts`.  |
| Host resolver returns `null` and a signed guest session exists                          | Checkout and order access continue to use the guest owner.                                                           | Specified / implemented / locally verified by existing starter checkout and order-history tests.          |
| Host resolver throws while no guest session exists                                      | Checkout stops with a service response and does not mint a guest cookie or create a guest-owned cart.                | Specified / implemented / locally verified in `packages/starter/tests/shopper-account-identity.test.ts`.  |
| Shopper accesses an order's private download                                            | The same host-resolved owner is checked against the download grant before media is read.                             | Specified / implemented / locally verified in `packages/starter/tests/private-download-delivery.test.ts`. |

The implementation supports an optional server callback in generated starter configuration. Local fixture tests do not validate a production host's session security, account persistence, recovery, or cross-device behavior. Provider acceptance is not applicable to owner resolution itself. Released behavior remains pending an installed artifact and representative host verification.

## Claim limitations

- This enables a host to connect its authenticated identity; it does not supply authentication or customer profile storage.
- Address management, profile edits, identity migration from guest to account, and order changes are outside this slice.
- A locally verified callback is not provider-host verification and does not establish complete ORD-011 or M06 parity.
