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

## Staff payment and fulfillment retries (FR-004, FR-008, FR-009)

- **Decision** Add two trusted CMS operations. Payment retry reads the stored verified event and
  calls the same processor as Stripe redelivery under the original Stripe account and mode.
  Fulfillment retry reads the paid order and checks all lines under the existing inventory locks
  before allocating stock. Grant both actions to CMS admins by default and honor explicit
  server-side host grants for other staff. Record the staff actor and target in the CMS audit
  trail. Keep handleable checkout record IDs in staff-only views and diagnostics.
- **Rationale** The current storage transactions and completed-effect records provide one boundary
  for provider replay, staff replay, and concurrent fulfillment retries. The existing staff
  status permission is a separate read capability.
- **Alternatives considered** Stripe-dashboard-only replay depends on provider tooling. A separate
  manual settlement function would duplicate payment evidence rules. Generic CMS edits would
  bypass the stock checks and require wider write privileges.

## Unpaid Stripe cancellation (FR-006, FR-010)

- **Decision** A shopper explicitly cancels their own recorded Stripe Checkout Session through a
  trusted POST. Use Stripe's Session expiration operation for an open Session. Retrieve the
  canonical Session when the outcome is uncertain. Confirm the same account, mode, and Session
  and require terminal unpaid evidence with no in-flight payment that can still succeed. Recheck
  persisted payment state under lock before releasing stock.
- **Rationale** Stripe expires open Sessions and prevents further completion after expiry.
  A browser return or an ambiguous Stripe response carries insufficient payment evidence.
  Any confirmed capture belongs to the existing verified settlement flow.
- **Alternatives considered** Automatic cancellation on return could destroy a resumable checkout.
  Waiting for natural expiry would keep inventory held after an explicit unpaid cancellation.
  [Stripe Session expiration](https://docs.stripe.com/api/checkout/sessions/expire)

## Guest order recovery (FR-001, FR-011)

- **Decision** The host supplies the guest designation from its verified shopper session.
  Bind it to the checkout and copy it to the paid order with the checkout email. Accept an order
  reference and email on a generic recovery request. Enqueue the same private request shape for
  eligible and ineligible submissions through the CMS outbox so the response does not wait on an
  order lookup or mail send. Keep only an environment-keyed digest of the submitted email in the
  request. Enqueue an app-defined CMS event containing the request reference in the same transaction.
  Match it to the recorded email in the worker and send through `setMailAdapter`.
  [Public CMS outbox](https://github.com/TanStack/cms/blob/41e86d5baadbfb75f15354a5ce45a790b9bb54e6/packages/core/src/server/outbox.ts)
- **Decision** Issue a cryptographically random 32-byte token with a **15-minute** lifetime and
  persist its digest. A recovery page opened from the email shows a confirmation action.
  The action redeems the link via POST and atomically issues a separate **30-minute** read-only
  grant for that order. Carry the grant in a secure, HttpOnly, same-site cookie.
- **Rationale** A generic queued response prevents the order lookup or mail send from revealing
  order existence. Digest storage limits exposure of recovery credentials. Explicit redemption
  keeps email link previews from consuming the one-time link. A scoped grant lets guests reopen the
  order while preserving existing cart and account authorization.
- **Alternatives considered** Host-owned order recovery would vary by storefront. A reusable order
  link would remain a transferable credential. Direct GET redemption would let a mail preview open
  the one-time link. The initial lifetimes are planning defaults, with mail delivery and resend
  policies exercised in the host integration test.
  [OWASP recovery guidance](https://cheatsheetseries.owasp.org/cheatsheets/Forgot_Password_Cheat_Sheet.html)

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

# Catalog read boundary

At CMS revision `41e86d5baadbfb75f15354a5ce45a790b9bb54e6`, the
`tancommerce/catalog` entry exposes `readCatalog()`, `CatalogProduct`, and `CatalogVariant`.
The implementation loads published product and variant pages through `listAs(publicContext(), …)`
from `@tanstack/cms-core/server`, then joins and validates the variants locally. That entry
therefore imports the CMS server engine and uses the host's registered CMS storage.

The pinned CMS also exposes public reads through its HTTP operations and
`@tanstack/cms-client`. Those surfaces can be used by a host that supplies a remote CMS
transport. They do not make the existing server-backed `tancommerce/catalog` entry edge-safe.

For an edge-safe follow-on, separate the pure catalog projection and validation from its data
source, define a host-supplied public-read transport with the same pagination and publication
semantics, and keep the existing server-backed API working. Add a build fixture for the target
edge runtime that fails on Node-only imports or server-engine dependencies. Exercise publication,
variant filtering, pagination, currency and inventory projection against both transports.
Claim support only after that bundle and runtime test passes.
