# Bulk order fulfillment

ORD-013 compares the order bulk-management workflow in the
[core inventory](./core-11-4-1-delta.md). Staff can select up to 25
eligible orders on the current page and request fulfillment.

Each order uses the existing single-store fulfillment operation and its own
authorization and transaction. A batch can partially succeed. Missing or
unauthorized orders are reported as not found. Ineligible orders remain
unchanged. An unconfirmed result can be retried through the idempotent
operation. Marketplace orders use the seller workflow.

Local tests cover mixed outcomes, duplicate and oversized input, permission
denial, HTTP and typed-client transport, and retry. Independent host and
released-artifact verification remain open. Bulk cancellation, refunds and
other status transitions are outside this slice.
