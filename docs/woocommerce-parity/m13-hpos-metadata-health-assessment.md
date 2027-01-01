# WooCommerce 11.4 HPOS metadata health assessment

| Reviewed            | 2027-01-01                                 |
| ------------------- | ------------------------------------------ |
| WooCommerce target  | 11.4.1, stable 2026-12-17                  |
| TanCommerce source  | `f5833671efe21527a7d16c9265c50ac561c232d7` |
| TanStack CMS source | `41e86d5baadbfb75f15354a5ce45a790b9bb54e6` |

## Decision

The specific 11.4 HPOS order-metadata row-count health check is **not applicable** to TanCommerce's current storage contract. It checks a WordPress/WooCommerce HPOS table and its per-order row density. TanCommerce orders are CMS documents in the `order` collection. TanStack CMS exposes pluggable document storage and does not define an HPOS metadata table or a portable metadata-row-count metric. Adding an equivalent check to the commerce core would either reproduce a WordPress-specific diagnostic or report backend-specific internals as if they were portable.

This disposition applies only to that 11.4 delta row. It does not close INT-10 or establish WooCommerce system-status parity. Existing TanCommerce operator status remains a bounded view of configured commerce handlers, schedules and redacted dead-letter summaries. General host health, database capacity monitoring, operational logs, full system reports, and independently deployed-host verification remain separate gaps.

## Evidence

- WooCommerce's [11.4 developer notes](https://developer.woocommerce.com/2026/12/01/woocommerce-11-4-pre-release/#new-site-health-check-for-hpos-order-metadata) say the new check uses estimated row counts to flag unusually large order-metadata tables based on total rows and average rows per order. It is specifically under Tools → Site Health for HPOS stores.
- WooCommerce's [HPOS documentation](https://developer.woocommerce.com/docs/features/orders/high-performance-order-storage/) identifies `_wc_orders_meta` as one of four HPOS order tables and describes HPOS as dedicated WooCommerce order storage.
- TanCommerce's [`order` collection](../../packages/core/src/collections/index.ts) stores explicit order fields and JSON snapshots as CMS documents. It has no generic HPOS-style metadata table or per-order metadata row counter.
- TanStack CMS's [storage architecture](https://github.com/alexasomba/cms/blob/41e86d5baadbfb75f15354a5ce45a790b9bb54e6/docs/architecture/storage.md) defines a pluggable `StorageAdapter`, PostgreSQL JSONB document storage, and optional per-collection adapters. The pinned [`StorageAdapter` contract](https://github.com/alexasomba/cms/blob/41e86d5baadbfb75f15354a5ce45a790b9bb54e6/packages/core/src/storage/types.ts) exposes document operations, transactions and optional schema migration, index and backup hooks. It has no portable order-metadata density or storage-capacity query.
- TanCommerce's current [operator status implementation](../../packages/core/src/commerce-operator-status.ts) reports storage name/read-only and schedule/dead-letter capabilities. It does not inspect database table internals or document payload sizes.

## Boundary and remaining work

If a supported host or storage adapter exposes a concrete capacity or oversized-document risk, that adapter or host may provide its own actionable diagnostic with a documented threshold and redaction behavior. The diagnostic must identify the backend and must not be presented as a core capability shared by all adapters without a portable contract. This assessment did not run a production database, inspect tenant data, or validate an independently deployed host.

The exact HPOS row-count check is therefore recorded as not applicable to the current TanCommerce/TanStack CMS contract. INT-10 still requires the remaining operator visibility and host evidence listed in the parity matrix.
