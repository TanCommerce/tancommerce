# M05 starter refund administration

## Scope and comparison

This increment exposes TanCommerce's existing single-store refund operations in the starter's
CMS-native Orders page. It compares with the order refund controls in the WooCommerce 11.3.2
[refund guide](https://woocommerce.com/document/woocommerce-refunds/) and pinned
[`wc_create_refund` behavior](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/wc-order-functions.php#L570) plus its
[stock-restoration helper](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/wc-order-functions.php#L3555).
The admin screen does not duplicate payment processing: Stripe refunds call the existing core
`tancommerceRequestStripeOrderRefund` operation, while offline refunds call
`tancommerceRecordManualOrderRefund` only after the external action has already happened.

## Implemented behavior

- Order detail returns only a redacted refund method (`stripe`, `manual_offline`, `marketplace`,
  or `unsupported`) and the confirmed refund total. Provider account, Checkout Session,
  PaymentIntent, and refund identifiers remain private.
- The starter configures the host authorization callback through the existing `orderRefunds`
  contract. The callback requires authenticated staff with `content.read` and `content.publish`,
  rejects agent/API-key and non-order-scoped sessions, and reuses the starter's single-store order
  grant inside the core operation's transaction.
- Eligible single-store Stripe orders can request a positive amount in currency minor units. The
  operation derives currency and payment identity from stored order data. Pending or unknown
  results reserve the amount and retain the exact request in the current browser tab's
  `sessionStorage`; a refresh can retry the same request ID and payload for provider readback.
  If browser storage cannot preserve the retry key, the screen sends no refund request.
- Confirmed offline orders require an external reference and record a merchant observation only.
  The screen says that this action does not move money.
- Itemized product refunds may select a positive integer quantity up to the remaining units. The
  server derives the partial gross and saved tax buckets from the checkout snapshot; client amount
  and tax fields are not accepted. The starter amount is an estimate for staff and is not
  authoritative.
- Itemized refunds may request a stock restoration step. TanCommerce restores only selected item
  quantities that the checkout attempt records as inventory reductions. A partial quantity refund
  restores only its selected quantity. A refund remains recorded if inventory restoration fails;
  the same request can retry that step without duplicating stock.
- Marketplace and unsupported orders never invoke either single-store refund operation. A fully
  refunded order can reconcile an earlier pending request, while a new refund is disabled when the
  confirmed total equals the stored order amount.

## Acceptance scenarios

1. Publishing staff opens a paid single-store Stripe order. The page shows its confirmed refund
   total and offers the Stripe action without exposing provider identifiers.
2. A Stripe request uses the amount entered by staff but gets currency and payment identity from
   stored order data. A confirmed provider success refreshes the order's confirmed total and
   payment state.
3. A pending or unknown Stripe result keeps the amount reserved, locks edits to that request, and
   instructs staff to reconcile it. After refreshing the page in the same browser tab as the same
   staff member, the screen retries the same UUID and payload rather than issuing a new refund.
4. When tab session storage is unavailable, the screen refuses to submit a new refund request.
5. Staff records an already completed offline refund with a required external reference. The
   response refreshes the total and the screen states that no money movement occurred.
6. A definitive manual-refund rejection clears the pending request so staff can correct the
   amount/reference. A network error or server error preserves the same request for safe retry.
7. Agent, API-key, read-only, and staff sessions scoped away from the order collection cannot
   submit a refund. The host order grant is checked again in storage.
8. Marketplace, unpaid, and unsupported payment methods do not render a single-store refund form.
9. A fully refunded order does not accept a new refund amount, but can reconcile the stored
   request after a lost browser response.
10. Staff selects an item and requests restock. An uncertain Stripe result leaves inventory alone;
    confirmed success restores only checkout-reduced inventory once. A missing or invalid variant
    leaves the refund recorded with restock marked failed, and retrying the same request after
    fixing the variant completes the restock once.
11. Staff selects one of two remaining units. The server records the saved per-unit gross and saved
    tax share, then a confirmed Stripe refund restores at most one checkout-reduced unit. An
    over-quantity selection or malformed saved component snapshot records no refund and changes no
    inventory.

## Evidence state

| Stage                  | State                                       | Evidence                                                                                                                                                                                                                                                                                                        |
| ---------------------- | ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Specified              | Defined for this bounded increment          | This document and the partial line quantity comparison                                                                                                                                                                                                                                                          |
| Implemented            | In this worktree; awaiting review and merge | Existing order-detail and retry flow plus integer quantity selection                                                                                                                                                                                                                                            |
| Locally verified       | Focused refund tests passed                 | Core refund component, administration and Stripe suites; starter Orders screen suite. Workspace build, `vp check`, hygiene, publint and declaration scan pass. A combined recursive test run hit one checkout-screen timeout under load; the same test passed alone and the full starter suite passed serially. |
| Provider/host verified | Not established                             | Tests use mocked operation responses; no representative host, Stripe account, or offline refund was exercised                                                                                                                                                                                                   |
| Released               | Not established                             | No package publication or clean-install verification                                                                                                                                                                                                                                                            |

## Remaining gaps and exclusions

This is not WooCommerce refund parity. It does not support fractional returned quantities or
arbitrary custom monetary allocations within a line, dedicated refund search/reporting, disputes,
asynchronous webhooks, scheduled reconciliation, Stripe Connect or other marketplace refund flows,
or customer notifications about refunds. Session recovery is scoped to the same browser tab and
staff identity; hosts still need a supported operations process for unresolved reservations when
that session is lost. Provider, host, release, and parity gates remain open. See [M05 partial line
quantity refunds](m05-partial-line-quantity-refunds.md) for the source comparison and focused
acceptance evidence.

## References

- [WooCommerce 11.3.2 refund creation](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/wc-order-functions.php#L570)
- [WooCommerce refund guide](https://woocommerce.com/document/woocommerce-refunds/)
- [Stripe create a refund API](https://docs.stripe.com/api/refunds/create)
- [Stripe refund states and timing](https://docs.stripe.com/refunds)
- TanStack CMS pinned by this repository: [authentication](https://github.com/TanStack/cms/blob/41e86d5baadbfb75f15354a5ce45a790b9bb54e6/docs/architecture/authentication.md),
  [storage transactions](https://github.com/TanStack/cms/blob/41e86d5baadbfb75f15354a5ce45a790b9bb54e6/docs/architecture/storage.md),
  and [operations registry](https://github.com/TanStack/cms/blob/41e86d5baadbfb75f15354a5ce45a790b9bb54e6/docs/mcp/operations-registry.md).
