# Customer backorder email controls

Compared against WooCommerce 11.4.1. References checked 2027-01-01. The
[product editor guide](https://woocommerce.com/document/managing-products/product-editor-settings/)
says “Allow, but notify customer” displays backorder notices through the
product, cart, checkout, order and customer email. The [product inventory
settings guide](https://woocommerce.com/document/configuring-woocommerce-settings/products/)
describes enabling backorder notifications for orders that create a backorder.
The [email settings guide](https://woocommerce.com/document/configuring-woocommerce-settings/emails/)
provides per-email enablement and subject/additional-content controls.

TanCommerce's private, idempotent customer-backorder delivery queue now uses
the merchant email settings. Backorder notification is enabled by default for
existing stores. Staff can disable it or set the subject and appended plain-text
content with the supported `{order_number}` placeholder. Content is escaped in
HTML output. Existing defaults retain the prior generated subject and message.

Acceptance scenarios verified locally:

- A persisted order with a permitted managed-stock notify backorder queues one
  private email for the saved customer. Duplicate order events do not queue or
  send duplicates.
- A configured subject and additional text are applied to the queued notice,
  including the saved order number.
- When staff disables the notice before dispatch, the queue records terminal
  `disabled` status and sends no email. Re-enabling the setting does not send
  that already-disabled notice.
- Without a mail adapter, the notice remains queued and the processor reports
  unsupported delivery. Temporary adapter failures retain the existing bounded
  retry and stable idempotency behavior.
- The backorder email path does not change order payment state. Existing tests
  cover saved recipient selection and no-email outcomes.

The core test uses the local CMS fixture and recording adapter. The starter host
verification uses a built core package and verifies staff settings persistence,
including the backorder choice and template. It does not verify external mail
delivery or an independently deployed host. Zero-minute reservation holds,
parent-managed shared inventory, full inventory-event email coverage, visual
preview and released-package behavior remain separate gaps.
