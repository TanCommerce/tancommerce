# Background order CSV export

ORD-016 extends the [order line CSV](./m06-order-line-csv.md) and
[summary CSV](./m06-order-summary-csv.md) with an opt-in background delivery
path. The reference is the official [WooCommerce Analytics guide](https://woocommerce.com/document/woocommerce-analytics/),
which describes emailed links for multi-page CSV exports and a one-week link
lifetime. The approved core comparison is WooCommerce 11.4.1. This increment
covers authorized order summaries and lines, with the existing exclusions for
customer details, costs and payment references.

## Ownership and operation

The CMS system collection stores private jobs. The host supplies a current
staff-session resolver, tenant-scoped filtered order discovery, per-order
authorization and an authenticated HTTPS URL. The existing mail adapter and CMS
scheduler deliver the link. The starter provides single-store callbacks when
explicitly configured with a staff resolver and application origin.

Requests use a requester-scoped idempotency key. A worker revalidates the staff
session and each order grant, checks filters and rejects duplicate or stalled
discovery. It publishes no partial CSV. Downloads require the same current staff
account and recheck every stored order grant. Jobs expire seven days after
completion. The limits are 5,000 orders and 50,000 line rows. Orders can change
during processing and the export is not a transactionally frozen snapshot.

## Acceptance and evidence

- Queue the same request twice and receive the same job. Reusing its ID with
  different filters or export kind fails.
- Process concurrently and obtain one completed job and one email notification.
- Deny another staff account and deny download after an order grant is revoked.
- Deny processing when the staff session or an order grant is revoked.
- The starter forwards filters, shows job status, and downloads through the
  authenticated operation. A host without background configuration cannot queue.
- Existing report export tests cover shared lease, expiry and mail retry logic.
  Local CMS and starter tests cover this order-specific path. Independent
  deployed-host scheduling, real email delivery and released artifacts remain
  unverified. Full customer-data export remains outside scope.
