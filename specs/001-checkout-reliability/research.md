# Checkout Design Decisions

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
the product has been withdrawn. When the shopper opens checkout, re-read the same catalog and
compare each line to its cart snapshot. Keep the cart unchanged so another quote still shows the
price change. The confirmation slice will revalidate the full review and reserve stock before
starting Stripe.

The pinned CMS Postgres adapter joins core reads and writes to the current transaction. It locks
documents across connections and uses savepoints for nested commits. Confirmation locks the
shopper's cart and the sorted catalog document sets, then reads the current published prices
and the overlapping stock holds. The attempt and all held quantities commit through a single
`commitDocument`. PGlite runs the same adapter with an embedded connection.
[CMS Postgres transaction contract](https://github.com/TanStack/cms/blob/41e86d5baadbfb75f15354a5ce45a790b9bb54e6/packages/store-postgres/README.md#transactions-and-outbox-primitives)

## Stripe Connect baseline

DashCommerce main at `c6bfb500c94239e166183eb63fd0df2550a7525f` groups repriced items by
seller and calculates commission. Its on-site intent and hosted Stripe checkout use destination
charges for a single seller and reject carts with multiple sellers or both platform and seller
items. Account onboarding, payout visibility and refund handling inform the TanCommerce parity
tests. Verify seller proceeds against stored allocations, including when a refund response is lost.
[On-site checkout](https://github.com/emdashCommerce/dashcommerce/blob/c6bfb500c94239e166183eb63fd0df2550a7525f/packages/core/src/routes/checkout.ts#L343-L379) · [Hosted checkout](https://github.com/emdashCommerce/dashcommerce/blob/c6bfb500c94239e166183eb63fd0df2550a7525f/packages/core/src/routes/checkout.ts#L806-L839) · [Seller allocation](https://github.com/emdashCommerce/dashcommerce/blob/c6bfb500c94239e166183eb63fd0df2550a7525f/packages/core/src/vendors/split.ts)

For TanCommerce, use Stripe Checkout Sessions for the hosted experience first and build an on-site
experience against the same confirmation and settlement contract. Destination charges send funds
to one connected account. Separate charges and transfers support distributing one payment across
several connected accounts. Stripe holds the platform responsible for fees, refunds, and disputes
on those charges, so mixed-seller support includes transfer reversals and reconciliation.
[Checkout Sessions](https://docs.stripe.com/api/checkout/sessions/create) · [Destination charges](https://docs.stripe.com/connect/destination-charges) · [Separate charges and transfers](https://docs.stripe.com/connect/separate-charges-and-transfers) · [Payment fulfillment](https://docs.stripe.com/checkout/fulfillment)
