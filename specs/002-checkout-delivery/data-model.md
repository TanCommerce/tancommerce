# Data Model: Fresh Storefront Checkout Delivery

This delivery slice introduces no new durable checkout entity. Canonical cart, quote, reservation, payment attempt, order and recovery states remain defined by [checkout reliability](../001-checkout-reliability/data-model.md). Existing validation, ownership and transition constraints remain in force.

The generated project has an **artifact source**: a published compatible package or an explicitly selected local packed candidate. Its source and resolved identity must be observable during validation. A local candidate is not a published release. All coupled checkout state must use one transaction-capable storage adapter.
