# Private Cart Design Decisions

## Cart ownership

Derive one cart key per plugin and host-verified identity. The host includes the tenant in the
identity when it serves multiple tenants. This keeps shopper auth separate from CMS staff auth
and allows operations to select the caller's cart without accepting a cart ID.

## CMS visibility

TanStack CMS's public-site context can serve a published document despite a restrictive collection
read rule. Store carts as committed, unpublished CMS documents, guard against publication, and deny
generic collection actions. The cart operations read committed state through the trusted server
context and pass an expected revision to the CMS when updating it.
[CMS operations registry](https://github.com/TanStack/cms/blob/41e86d5baadbfb75f15354a5ce45a790b9bb54e6/docs/mcp/operations-registry.md) · [Upstream ecommerce integration](https://github.com/TanStack/cms/blob/41e86d5baadbfb75f15354a5ce45a790b9bb54e6/starters/ecommerce-storefront/CMS-INTEGRATION.md)

## Stock and price

Require a published parent product and active, published variant when assigning a positive quantity.
Use its current price in minor units for the cart snapshot. Quantity zero removes a line even if
the product has been withdrawn. Checkout will recalculate the total and reserve stock.
