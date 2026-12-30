# Commerce operator status

The [WooCommerce system status guide](https://woocommerce.com/document/understanding-the-woocommerce-system-status-report/)
and [scheduled actions guide](https://woocommerce.com/document/understanding-the-woocommerce-system-status-report/scheduled-actions/)
cover operational visibility. TanCommerce exposes a bounded view of the
TanStack CMS dispatcher through opt-in staff operations. This is not a full
WooCommerce system report or a general CMS administration interface.

Configure `operatorStatus` on the checkout-enabled plugin with the exact
registered TanCommerce `handlerIds` for the store. The host owns this allowlist
and must keep it scoped to the staff's store. Unknown IDs cause a configuration
error. A staff session with store settings access can call
`tancommerceGetOperatorStatus`. The response includes storage capability
flags, disabled handlers, matching cron schedules and matching dead-letter
handler summaries. It excludes event payloads, raw errors and schedule payloads.
An optional offset pages through the CMS dead-letter list, including pages
that contain no matching commerce failures. A null next offset ends the scan.

Set `allowEnable: true` to expose `tancommerceEnableOperatorHandler` for
staff with update access. It uses the CMS handler enable operation for an
allowlisted ID. It enables future processing and does not replay dead letters
or retry a specific event. Review the underlying failure and downstream
idempotency before enabling a handler. Replay and global CMS maintenance remain
host operations.

The [integration test](../../packages/core/tests/commerce-operator-status.test.ts)
exercises a failed handler, its disabled state, a cron schedule, redaction,
staff access and the enable boundary.

After building the workspace, run
`pnpm --dir packages/starter run operator-status:verify-host`. The script
uses the built TanCommerce package in a local CMS/PGlite host with manual event
dispatch. It checks staff denial, a disabled handler, a cron schedule, redaction,
denial for an unlisted handler, and enabling without replay. Starter CI runs
this check after building the package. It passed locally on 2026-12-30.

This establishes behavior in the source-pinned local host. A separately
installed release artifact and an independently deployed host remain
unverified. The check does not establish full WooCommerce system status parity.
