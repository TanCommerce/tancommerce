# Order reference editing and structured line preservation

ORD-021 compares preservation of non-text extension line details during order edits in WooCommerce 11.4.1. The [versioned delta](./core-11-4-1-delta.md) records the reference.

An authorized CMS staff member can edit the merchant reference on an order. The operation checks the host's per-order grant inside the write transaction, requires CMS read, write and publish permissions, and rejects stale revisions and pending authoring changes. The write retains the original order document and its raw line items, including structured extension values. Only the reference and its last-editor metadata are changed.

Local tests cover preservation of nested values, denied access, stale revisions and rejection of structured input. The operation does not edit line items, payment amounts, customer identity or shipping addresses. Extension-owned values remain controlled by their extensions. Independent host and released-artifact verification remain open.

The same preservation check also runs through partial fulfillment, fulfillment
voids and Stripe refund replay. Tests compare the stored raw items before and
after each write, using nested objects, arrays, booleans, zero and null values.
The refund test also checks that replay submits only one provider request.

These are local storage and mocked-provider tests. They do not establish
extension-specific editing, independent host behavior or a released artifact.
