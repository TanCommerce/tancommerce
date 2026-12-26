# Order reference editing

ORD-021 compares preservation of non-text extension line details during order edits in WooCommerce 11.4.1. The [versioned delta](./core-11-4-1-delta.md) records the reference.

An authorized CMS staff member can edit the merchant reference on an order. The operation checks the host's per-order grant inside the write transaction, requires CMS read, write and publish permissions, and rejects stale revisions and pending authoring changes. The write retains the original order document and its raw line items, including structured extension values. Only the reference and its last-editor metadata are changed.

Local tests cover preservation of nested values, denied access, stale revisions and rejection of structured input. The operation does not edit line items, payment amounts, customer identity or shipping addresses. Extension-owned values remain controlled by their extensions. Independent host and released-artifact verification remain open.
