# Checkout Recovery Requirements Checklist

**Purpose** Review the requirements for Stripe payment recovery, stock protection, and private order access.  
**Created** 2026-12-11  
**Feature** [Checkout reliability](../spec.md)  
**Design references** [Implementation plan](../plan.md), [payment contract](../contracts/checkout-payment.md), and [guest recovery contract](../contracts/guest-order-recovery.md)  
**Review ownership** The reviewer marks `[x]` when a requirement meets the stated criterion. The checkmark records acceptance of the requirement's quality.

## Payment evidence and staff replay

- [x] CHK001 Does the spec require fresh review for every change to a confirmed pricing input, including an unavailable shipping method when its replacement costs the same? [Spec §FR-002, Spec §US1.4]
- [x] CHK002 Do the spec and payment contract agree on the evidence required to settle against the confirmed server total, including the Stripe account and mode, Session, and linked successful capture? [Spec §FR-003, Payment contract §Verified Stripe outcomes]
- [x] CHK003 Do the requirements distinguish missing evidence from a definitive mismatch, with a clear payment disposition, stock effect, and staff diagnostic for each? [Spec §FR-003, Spec §SC-003, Payment contract §Verified Stripe outcomes]
- [x] CHK004 Is eligibility for staff replay defined for recorded verified events, including which pending states can be retried after Stripe redelivery ends and how processed or ignored events are handled? [Spec §FR-004, Spec §US2.8, Payment contract §Staff recovery]
- [x] CHK005 Is the same standard of evidence and settlement required for startup rechecks, Stripe redelivery, and staff replay? [Spec §FR-003, Spec §FR-004, Payment contract §Notification intake and replay]
- [x] CHK006 Do the acceptance criteria state what remains pending when processing is interrupted and how many order and inventory effects can result from concurrent retries? [Spec §FR-004, Spec §SC-002]
- [x] CHK007 Do the requirements identify the stored payment outcome as authoritative when a shopper returns from Stripe or refreshes the checkout result? [Spec §FR-005, Spec §US2.4]

## Reservations, cancellation, and fulfillment

- [x] CHK008 Do the requirements distinguish the stock disposition for definitive failure, normal expiry, retryable failure, and verified cancellation? [Spec §FR-006, Spec §Edge Cases, Payment contract §Verified Stripe outcomes]
- [x] CHK009 Do the spec and payment contract agree that cancellation requires an explicit request from the owning shopper and that returning from Stripe preserves the hold? [Spec §FR-010, Spec §US3.6, Payment contract §Explicit shopper cancellation]
- [x] CHK010 Is the unpaid outcome required for cancellation defined precisely enough to distinguish a terminal unpaid Session from a Session whose payment may still complete? [Spec §FR-010, Payment contract §Explicit shopper cancellation]
- [x] CHK011 Are the hold and shopper status requirements clear when the Session reference is missing, Stripe times out, or a delayed payment is still processing? [Spec §US3.6, Payment contract §Explicit shopper cancellation]
- [x] CHK012 Are the expected outcomes specified when cancellation is repeated or overlaps with a verified payment, including the maximum number of releases and preservation of paid state? [Spec §FR-010, Spec §US3.6, Payment contract §Explicit shopper cancellation]
- [x] CHK013 Do the late-payment and staff stock-reduction requirements specify the paid order status, the fulfillment exception, and zero partial stock decrements when any line is unavailable? [Spec §FR-007, Spec §US3.2, Spec §US3.4, Spec §SC-004]
- [x] CHK014 Is stock available for a staff fulfillment retry defined across every order line after accounting for other active reservations? [Spec §FR-008, Spec §US3.5]
- [x] CHK015 Do the acceptance criteria quantify the inventory effects of an insufficient-stock retry and of concurrent retries after replenishment, while preserving the original order and payment? [Spec §FR-008, Spec §SC-005]

## Staff authorization and private records

- [x] CHK016 Do the spec and payment contract identify who can list recovery targets and invoke each retry, including default CMS admin access, explicit host grants for other staff, and the limits of shopper ownership and read access? [Spec §FR-001, Spec §FR-009, Payment contract §Staff recovery]
- [x] CHK017 Do the requirements specify which records and stock effects must remain unchanged when authorization for payment replay or fulfillment retry fails? [Spec §FR-009, Spec §Edge Cases]
- [x] CHK018 Are the permitted fields for staff recovery views and the required retry audit details defined well enough to distinguish information for reconciliation from private checkout data? [Spec §FR-001, Spec §FR-009, Payment contract §Staff recovery]
  - Reviewed against the allowlisted fields and audit requirements in the payment contract.
- [x] CHK019 Do the privacy criteria cover both dedicated checkout operations and generic CMS access for anonymous callers and other shoppers? [Spec §FR-001, Spec §US1.2, Spec §SC-001, Constitution §V]

## Guest order recovery

- [x] CHK020 Do the spec and guest recovery contract agree on eligibility for a paid guest order, how guest ownership is established, and which verified checkout address can receive the link? [Spec §FR-011, Spec §US1.5, Guest recovery contract §Request and email]
- [x] CHK021 Is the uniform acknowledgement requirement defined for eligible, unknown, unpaid, account-owned, and throttled requests, including requests with a mismatched email? [Spec §FR-011, Spec §SC-006, Guest recovery contract §Request and email]
- [x] CHK022 Are the link and order access grant lifetimes defined separately, including when each lifetime starts and which action consumes the link? [Spec §FR-011, Guest recovery contract §Redeem and read the order]
- [x] CHK023 Are the host mail dependency and reissue requirements clear, including what happens to a previous link after a delivery retry and after successful redemption? [Spec §FR-011, Guest recovery contract §Request and email, Constitution §II]
- [x] CHK024 Do the requirements bound the grant to a single paid order and define which private data and recovery credentials may appear in responses, caches, logs, or telemetry? [Spec §FR-001, Spec §FR-011, Guest recovery contract §Redeem and read the order]
- [x] CHK025 Do the acceptance criteria specify the maximum successful redemptions under concurrency and the number of order records exposed by an expired or previously redeemed link? [Spec §FR-011, Spec §SC-006]

## Acceptance and traceability

- [x] CHK026 Do the cancellation acceptance criteria distinguish making a held unit available to the next shopper from changing the on-hand stock count? [Spec §FR-006, Spec §FR-010, Spec §US3.3, Quickstart §Verify the clarified paths after implementation]
- [x] CHK027 Do the planned tasks and verification scenarios explicitly cover staff payment replay and fulfillment retry, staff authorization, explicit cancellation, and guest recovery? [Gap, Spec §FR-004, Spec §FR-008, Spec §FR-009, Spec §FR-010, Spec §FR-011]

## Notes

- Use this checklist during review of the spec, plan, and contracts before implementing the clarified recovery paths. Record the supporting section or required edit beside each item.
- Leave items unchecked while they await review or clarification. `/speckit-implement` reads the checkbox state as a gate. Reviewers own the markers.
- Consult the [existing tasks](../tasks.md) and the [quickstart verification scenarios](../quickstart.md#verify-the-clarified-paths-after-implementation) for acceptance coverage.
