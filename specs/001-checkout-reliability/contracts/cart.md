# Private Cart Operations

Enable `createTancommerceDefinition({ cart: true })` in the build-time CMS definition. Pass the
same definition and `resolveCartOwner(request)` to `tancommerce()` on the server. The resolver
returns a stable namespaced identity after verifying the host's shopper session, or `null` for an
anonymous caller. Include the tenant in the identity when the host serves multiple tenants.

| Operation                | Method | Input                     | Result                                                    |
| ------------------------ | ------ | ------------------------- | --------------------------------------------------------- |
| `tancommerceGetCart`     | GET    | Empty object              | The caller's `{ items, currency }`                        |
| `tancommerceSetCartItem` | POST   | `{ variantId, quantity }` | The caller's updated cart. Quantity zero removes the line |

Both operations use the CMS `/api/cms/v1/ops/` transport. Unverified shoppers receive `401`.
Unknown input fields receive `400`, including cart IDs, owner identifiers, or unit amounts.
Stock and currency conflicts return `409`. Generic CMS collection reads expose no cart records
to shoppers or anonymous callers. Generic staff editing is disabled for the collection.
