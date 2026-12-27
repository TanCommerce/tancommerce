# Coupon setup blueprint

WooCommerce 11.4.1 provides [CLI settings](https://developer.woocommerce.com/docs/wc-cli/wc-cli-commands/wc-settings/)
and [store setup guidance](https://woocommerce.com/document/woocommerce-blueprints/).
INT-20 compares the operator outcome with CMS-owned operations.

Authorized CMS staff can export a version 1 blueprint containing only coupon
enablement and calculation order. The destination reads its own versions before
importing. Import validates the entire blueprint, checks both versions under a
collection lock and writes both settings in one atomic transaction. A stale
version, unknown field, unsupported schema, missing storage capability or
unauthorized session fails without applying the import.

The blueprint contains no credentials, customer data or source-store revisions.
It does not export products, coupons, payment credentials or other store settings.
The host owns transport, storage and operator recovery. A full store blueprint,
CLI integration and released-host verification remain open.

Run `vp test --maxWorkers=2 packages/core/tests/coupon-setup-blueprint.test.ts`.
