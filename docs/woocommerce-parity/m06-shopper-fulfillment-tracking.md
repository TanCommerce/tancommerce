# M06 shopper fulfillment tracking

An order owner can see the carrier, tracking number and optional HTTPS link
from an active manually recorded fulfillment. The same projection is used
for authorized guest order recovery. Voided records and records without valid
tracking are omitted. Staff identity, request identity and audit timestamps
remain private.

| Scenario                                       | Expected outcome                                              |
| ---------------------------------------------- | ------------------------------------------------------------- |
| Owner reads an order with active tracking      | The delivery section shows the carrier, number and safe link. |
| Staff voids the record                         | Its tracking disappears from the shopper view.                |
| A different shopper requests the order         | The order is not found.                                       |
| Tracking has an unsafe URL or malformed fields | Manual tracking is omitted.                                   |

This uses the existing shopper delivery display and ownership checks.
It does not send notification emails or cancel shipments. The local CMS
ownership tests are in `packages/core/tests/shopper-order-history.test.ts` and
`packages/core/tests/guest-order-recovery.test.ts`. After building, run
`cd packages/starter && node scripts/verify-fulfillment-host.mjs` to verify
tracking and void visibility through the built CMS HTTP handler. The fixture
uses local PGlite and test identity adapters. Independent host and released
artifact verification remain open.
See the [fulfillment lifecycle comparison](./m06-void-fulfillment.md).
