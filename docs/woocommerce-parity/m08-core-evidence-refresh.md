# Supplemental core evidence

The following bounded assessments use TanCommerce revision `983e7cf07379c0f7cde77db6c82346dcfa46addd`.
They supplement the original index snapshot and leave the core claim blocked.
WooCommerce reference links and versions remain on each index row.

| Row     | Local evidence                                                                                         | Remaining scope                                                                                         |
| ------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| CAT-025 | [Shopper lists](./m02-shopper-product-lists.md), `shopper-product-lists.test.ts`                       | Account lists only. Sharing, guest lists, transfer to cart and released host checks remain open.        |
| INT-08  | [Order webhooks](./m15-order-webhooks.md), `order-webhooks.test.ts`, `order-webhooks-dispatch.test.ts` | Order events only. Full topic catalog, host network controls and external delivery remain open.         |
| ORD-013 | [Bulk fulfillment](./m06-bulk-fulfillment.md), `bulk-order-fulfillment.test.ts`                        | Per-order fulfillment in this snapshot. Later bounded actions are recorded in their own evidence files. |
| ORD-016 | [Order summary CSV](./m06-order-summary-csv.md), `order-summary-csv.test.ts`                           | Current-page summaries only. Full and background exports remain open.                                   |

Run the listed tests from the repository root with
`vp test --maxWorkers=2` followed by their paths under `packages/core/tests`.
Local tests do not establish host, provider, published artifact or full reference
coverage. Independent review and the remaining required rows still gate a claim.

Later ORD-013 evidence includes [bulk offline cancellation](./m06-bulk-offline-cancellation.md)
and [bulk order details email](./m06-bulk-order-details-email.md). These actions
remain subject to their documented eligibility and host verification limits.
