# M05 manual offline payment methods

## Reference and scope

This evidence covers WooCommerce core rows PAY-11 through PAY-15 for direct bank transfer,
cheque, and cash on delivery. The approved comparison used WooCommerce **11.3.2**, tag
`aada54f1a9169e352e1bb32be99a5949dbafe6d7`, with core inventory revision 0.3 approved
2026-12-14. The 11.3.2 behavior was checked against its tagged gateway code and the official
[BACS](https://woocommerce.com/document/bacs/),
[Check Payments](https://woocommerce.com/document/cheque/), and
[Cash on Delivery](https://woocommerce.com/document/cash-on-delivery/) guides on 2026-12-18.

The official release listing was checked again on 2026-12-23: WooCommerce **11.4.1** is now the
latest stable release, dated 2026-12-17. This evidence remains pinned to the approved 11.3.2
baseline until the parity baseline is explicitly advanced. It does not cover the 11.4.1 delta.

## Capability matrix

| Row    | Reference capability and source                                                                                                                                                                                                                                                                                                       | TanCommerce boundary                                                                                                                                              | Status and acceptance evidence                                                                                                                                                                                                            | Remaining parity gap                                                                                 |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| PAY-11 | Gateway availability is rechecked at checkout submission. [WooCommerce 11.3.2 checkout validation](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/class-wc-checkout.php#L1133)                                                                                                                   | `tancommerce` resolves server-owned settings and eligibility; the host provides identity and storage.                                                             | Implemented; locally verified by core offline checkout tests and the starter CMS-host journey for all three methods. Disabled, stale, ineligible, provider-started, expired, zero-total, and marketplace cases are covered by core tests. | No marketplace offline method support. The host must configure atomic storage and identity.          |
| PAY-12 | Merchant settings for payment methods. [WooCommerce 11.3.2 payment gateway settings](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/admin/settings/class-wc-settings-payment-gateways.php#L113)                                                                                                  | Settings schema and staff-authorized operations in `tancommerce`; example form in the generated starter; authorization policy remains host-owned.                 | Implemented; locally verified by settings and starter screen tests, including permission denial, invalid settings, accessible labels, and CMS light/dark theme tokens.                                                                    | The starter requires a known order ID from the host's order surface; it is not a shared order queue. |
| PAY-13 | Direct bank transfer instructions and merchant confirmation of cleared funds. [Tagged BACS gateway](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/gateways/bacs/class-wc-gateway-bacs.php) and [official guide](https://woocommerce.com/document/bacs/).                                        | `tancommerce` snapshots instructions and account details on the order; starter displays them to the owner and records staff receipt observations.                 | Implemented; locally verified for private order instructions, exact full amount, currency, staff attribution, idempotent recording, and unpaid-to-paid transition.                                                                        | No actual cleared bank transfer has been observed in a representative merchant host.                 |
| PAY-14 | Cheque orders remain unpaid until the cheque clears. [Tagged cheque gateway](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/gateways/cheque/class-wc-gateway-cheque.php) and [official guide](https://woocommerce.com/document/cheque/).                                                         | Same core and starter boundary as PAY-13.                                                                                                                         | Implemented; locally verified through core tests and the representative CMS-host journey for checkout, owner read, staff receipt, and paid transition.                                                                                    | No actual cleared cheque has been observed in a representative merchant host.                        |
| PAY-15 | COD can be limited to shipping methods and virtual-order policy; payment remains due until cash collection. [Tagged COD gateway](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/gateways/cod/class-wc-gateway-cod.php) and [official guide](https://woocommerce.com/document/cash-on-delivery/). | `tancommerce` checks the selected server-resolved delivery method and records collection; the starter configures the method and records an authorized collection. | Implemented; locally verified for physical delivery eligibility, disallowed pickup, virtual-order policy, exact full collection, attributed receipt, and no provider initialization.                                                      | No actual delivery and cash collection has been observed in a representative merchant host.          |

## Local verification

The implementation is in merged [core PR #144](https://github.com/TanCommerce/tancommerce/pull/144)
and [starter PR #145](https://github.com/TanCommerce/tancommerce/pull/145). The starter test
`packages/starter/tests/offline-payment-screen.test.ts` now exercises bank transfer, cheque, and
COD against a local CMS host fixture. For COD it configures a delivery zone and method, selects
that method, confirms the order, records a cash collection, and checks the resulting paid order.
All three cases assert that the hosted provider initializer was not called.

Focused local result on 2026-12-23:

- `packages/starter/tests/offline-payment-screen.test.ts`: 11 passed.
- Core suites: `offline-payment-checkout.test.ts`, `offline-payment-cod.test.ts`,
  `offline-payment-receipt.test.ts`, and `offline-payment-settings.test.ts`: 23 passed. They cover server totals,
  ownership, staff permissions, exact amount and currency, idempotency, failure cases, COD
  delivery restrictions, and settings concurrency.
- `node scripts/woocommerce-parity/verify-offline-published-consumer.mjs`: a fresh temporary npm
  consumer installed `tancommerce@0.1.1` with CMS packages packed from pinned source revision
  `41e86d5baadbfb75f15354a5ce45a790b9bb54e6`; bank transfer, cheque, and COD journeys passed.

The starter fixture uses synthetic receipts. It proves local application and storage behavior; it
does not prove that money cleared or cash was collected outside the test host.

## Evidence stages and limits

| Stage             | State                                   | Evidence                                                                                                                                                                          |
| ----------------- | --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Specified         | Recorded for these rows                 | Pinned 11.3.2 reference rows and bounded outcomes above.                                                                                                                          |
| Implemented       | Passed                                  | Core and starter changes are merged in PRs #144 and #145.                                                                                                                         |
| Locally verified  | Passed                                  | Core offline suites and the 11-case starter offline screen suite.                                                                                                                 |
| Provider verified | Not applicable                          | These methods do not call an online provider; the starter test asserts the provider initializer is not called.                                                                    |
| Host verified     | Open                                    | No external representative merchant host and real receipt observation has been provided.                                                                                          |
| Released          | Published and locally consumer-verified | `tancommerce@0.1.1` installed in a clean temporary consumer and passed all three synthetic journeys against the pinned CMS host. No production host or real receipt was verified. |

The release gate remains open until a clean consumer install verifies the released artifact and an
authorized staff member records a real cleared bank transfer, cleared cheque, and cash-on-delivery
collection in a representative host. Each observation must correlate the order, method, exact
amount and currency, staff actor, time, and resulting payment transition. Redact customer and bank
details that are not required for that evidence.

Marketplace offline checkout, partial receipts, overpayment reconciliation, automatic bank
matching, uploaded proof of payment, and provider-initiated offline refunds are unsupported. An
offline refund request reports that manual reconciliation is needed; it does not assert that money
was returned. This slice is not full M05 payment parity or a WooCommerce core parity claim.
