# M16 historical refund reconciliation

The [WooCommerce refund API](https://developer.woocommerce.com/docs/apis/rest-api/v3/refunds/)
and [order refund API](https://developer.woocommerce.com/docs/apis/rest-api/v3/order-refunds/)
were reviewed on 2026-12-28 for the 11.4.1 baseline. TanCommerce's authenticated
staff order detail exposes recorded refund history and the refunded amount.
The comparison reads supplied files and never creates a refund or contacts a provider.

```sh
node scripts/woocommerce-parity/reconcile-refunds.mjs source.json mappings.json targets.json
```

The source contains `woocommerceVersion`, `currencyDecimals`, `orders` and
`refunds`. Each order needs its ID, currency, decimal-string total and complete
`refunds` ID list. Each refund uses the wrapper
`{ "orderId": 1, "data": { "id": 11, "amount": "2.50" } }`.
Supply mappings for the refunded orders only, for example

```json
[
  {
    "sourceOrderId": 1,
    "targetOrderId": "order-a",
    "refunds": [{ "sourceRefundId": 11, "targetRequestId": "request-a" }]
  }
]
```

Supply an array of complete authorized `tancommerceGetAdminOrder` result
objects for those orders. Each needs `orderId`, `currency`, `refundedAmount`
and `refundHistory` with recorded `requestId` and integer minor-unit `amount`.
Review identity mappings independently. Do not include credentials or payment
instrument data. Protect all files as merchant data.

The tool compares each mapped event, checks missing and extra events, verifies
the recorded order refund total, and reports exact per-currency totals.
Exit 0 means the supplied amounts match, 1 means differences exist and 2 means
invalid input. Missing or cross-order source references and refunds exceeding
the source order total are rejected. Run the local tests with
`node --test scripts/woocommerce-parity/reconcile-refunds.test.mjs`.

A match does not prove that a provider returned money, that the target ledger
was created by an authorized migration, or that the exports are complete.
Refund line quantities, tax and shipping components, restocking, original
timestamps, reasons and provider references need separate verification.
The existing unadjusted order planner does not import refunded orders.
No cutover is authorized by this comparison.
