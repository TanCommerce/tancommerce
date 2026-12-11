# Verify Checkout and Recovery

Use Node 22.18+ with Vite+ and pnpm. From a fresh workspace, run:

```sh
vp run cms:prepare
vp install --frozen-lockfile
vp run --filter tancommerce test tests/cart.test.ts
vp run ready
```

The cart tests use the real CMS HTTP handler with PGlite and independent shopper and guest sessions.
They verify an owner can reopen their cart, a second shopper receives their own cart, and a caller
without a verified session receives 401. The tests confirm that a real unpublished record exists
before checking generic CMS get and list for anonymous and non-owner callers. They also cover
price and stock validation, direct writes, publication protection, and concurrent changes.

The same tests populate a cart, edit a published variant through CMS storage, and call
`tancommerceGetCheckoutQuote` with the shopper session. Two units repriced to USD 31.00 and
one at USD 23.00 produce a merchandise subtotal of USD 85.00. The original cart still shows
the amounts recorded when the items were added. The tests cover stale prices, quote versions,
caller isolation, input validation, inventory changes, and mixed currencies.

Confirmation tests verify a stale quote writes no attempt, a repeat request returns the same
confirmation, and only one of two concurrent shoppers can reserve the last unit. When the hold
expires, the other shopper can reserve it while the physical inventory count remains unchanged.
A rollback test verifies that the CMS write stays inside its enclosing transaction.

To run the same scenarios against a PostgreSQL connection pool, pass a connection string for a
disposable database. The tests create randomized table prefixes and require permission to run the
CMS migrations and install `pg_trgm`.

```sh
TANCOMMERCE_TEST_POSTGRES_URL=postgresql://localhost/tancommerce_test \
  vp run --filter tancommerce --no-cache test tests/cart.test.ts
```

Quote and reservation tests require no Stripe credentials.

## Verify payment settlement

Run the CMS HTTP and PGlite suites. `cart.test.ts` covers private cart, quote and reservation
behavior. The payment, cancellation, staff recovery, and guest recovery suites share that
fixture and use controlled Stripe responses, a test mail adapter, and an adjustable clock.

```sh
vp run --filter tancommerce test
vp run --filter @tancommerce/starter test
```

Repeat the core suite against a disposable PostgreSQL database to exercise row locks across
connections. The existing-host migration test also uses `psql` from `PATH` to run host-owned
SQL against that database.

```sh
TANCOMMERCE_TEST_POSTGRES_URL=postgresql://localhost/tancommerce_test \
  vp run --filter tancommerce --no-cache test
```

- **Catalog write denial (T007).** Use the shopper session against the CMS `save` operation.
  Verify denial and the unchanged stored variant price through a trusted read.
- **First-delivery success (T013).** Confirm and start through the CMS HTTP handler, check that
  the Session ID was stored, then submit a matching verified paid event. Verify one private paid
  order, its amount, currency and PaymentIntent ID, and one stock decrement per reserved item.
- **Definitive decline (T014).** Start a separate hosted checkout and check its stored Session ID.
  Submit a matching verified unpaid `checkout.session.async_payment_failed`. Verify failed status,
  no paid or fulfillable order, unchanged on-hand stock, and a released hold. Exercise a retryable
  card failure separately and verify its hold remains active.

Use the [notification replay contract](./contracts/checkout-payment.md#notification-intake-and-replay)
to verify the early-event `503`, recovery after Session persistence, and provider redelivery after
an interrupted recheck. In Stripe test mode, verify hosted success and a retryable card failure.
Verify definitive decline with a delayed payment method if the test account supports one, and
record the external verification gap if it does not. The PGlite decline case uses a controlled
provider outcome and can run without that account capability.

## Verify the clarified paths after implementation

| Scenario                       | Exercise                                                                                                                                                                                                                                 | Expected result                                                                                                                                                                                                                 |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Recorded payment retry         | Persist a valid pending Stripe event, remove the reason it could not settle, then retry as CMS admin without sending another webhook. Repeat concurrently with provider redelivery.                                                      | One verified payment, one paid order, and one decrement per reserved variant. Unavailable capture evidence keeps the event retryable. An ignored mismatch retains its disposition.                                              |
| Retry permission               | Repeat both retry operations as an admin, a host-granted staff member, an ungranted editor, the shopper, and an anonymous caller.                                                                                                        | Admin and host-granted staff can retry. Every denied caller leaves events, orders, reservations, and inventory unchanged. Retried actions record the staff actor in the audit trail.                                            |
| Fulfillment retry              | Use a paid exception with two lines. Leave one variant short or held by another shopper, then make all required stock available and submit two staff retries concurrently.                                                               | The first attempt leaves stock and the exception intact. The successful retries converge on the original paid order marked ready, with one decrement per line.                                                                  |
| Unpaid cancellation            | Start a held checkout. Return from Stripe. Then cancel explicitly with a verified expired unpaid Session. Repeat cancellation and exercise the existing hold around a timeout and a concurrent paid completion.                          | Return preserves the hold. Verified cancellation releases it once and permits another shopper to reserve the stock without adjusting on-hand inventory. An uncertain or paid outcome never releases stock through cancellation. |
| Uniform guest recovery request | Exercise matching guest order and email, incorrect email, unknown reference, unpaid order, account-owned order, and throttling. Drive the CMS event dispatcher and inspect the test mail adapter.                                        | The request response is identical. Only the eligible guest request sends mail, to the recorded checkout address. The request path returns before the mail adapter responds.                                                     |
| Guest grant scope and expiry   | Use a fresh browser session. Open the link twice before redeeming, then race two redemption posts. Retry expired and used links and advance the clock past the grant expiry. Attempt to read a second order and private CMS collections. | Opening the link consumes nothing. At most one POST succeeds and yields the one-order grant. Expiry and cross-order checks deny reads. Unauthenticated CMS reads expose no private records.                                     |

Use the [staff and cancellation contracts](./contracts/checkout-payment.md) and
[guest recovery contract](./contracts/guest-order-recovery.md) for expected responses and
[stored fields](./data-model.md) for trusted database checks.

## Verify the starter

Use the [starter configuration](../../packages/starter/README.md#enable-checkout) and run
`vp run --filter @tancommerce/starter dev` with a Stripe test-mode account and an inbox-capturing
mail adapter. Use HTTPS for guest recovery so the host can issue secure grant cookies. Exercise
a paid guest checkout in one browser and redemption in another. Verify that the Stripe return
reads persisted status, browser navigation preserves an unpaid hold, and explicit cancellation
follows the verified Stripe outcome.

The automated suites exercise hosted Session startup and retry, success and definitive decline
settlement, retryable card failure, and persisted status refresh with controlled provider responses.

On 11 December 2026, the local starter was exercised against Stripe test mode with CLI webhook
forwarding. A USD 24.00 test checkout completed and Stripe reported the Session paid; the recovery
screen recorded its event as processed, and the result page showed the paid order ready for
fulfillment. A later paid test checkout updated automatically after returning from Stripe.
A separate insufficient-funds test card was declined; Stripe reported the Session open and unpaid
with its PaymentIntent requiring a new payment method. The starter showed the checkout as pending
after returning and after a full page refresh. No actual funds were moved.

The definitive delayed-payment decline was also verified in Stripe test mode using ACH Direct
Debit. The account's ACH capability was active but its default test Checkout configuration was
off; ACH was enabled temporarily to create the test Session and restored to off afterward. After
the test microdeposit was verified, Stripe emitted an unpaid
`checkout.session.async_payment_failed` for insufficient funds. The recovery screen showed the
event as processed, and the result page showed the payment as failed after a full refresh. A
system-context read confirmed the reservation was released for `definitive_failure`, payment and
reservation effects were recorded, and no order was created.

The guest-recovery delivery and redemption flow described above has not been verified in this
Stripe test-mode exercise.

Finish with `vp run ready`.
