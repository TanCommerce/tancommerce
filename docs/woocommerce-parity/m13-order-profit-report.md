# M13 saved-cost profit report

REP-04 requests profit reporting alongside saved cost inputs. The [WooCommerce COGS guide](https://woocommerce.com/document/woocommerce-cost-of-goods-sold-cogs/) describes cost snapshots and notes the limits of its Analytics integration. This report is a TanCommerce reporting extension to that bounded comparison, not evidence of WooCommerce Analytics equivalence.

The staff-only `tancommerceGetOrderProfitReport` operation uses the existing host-authorized order discovery and rechecks access to each order in storage. It reports merchandise net sales after allocated discounts and recorded refunds, remaining saved item cost, and their difference in each currency. It excludes tax, shipping, fees and marketplace seller accounting. Date attribution follows original order placement. Missing historical costs remain unknown, including when other orders have zero cost. Missing sales or refund allocations make the affected currency totals unavailable. Malformed or inconsistent data fails closed.

[Pure report tests](../../packages/core/tests/order-profit-report.test.ts) cover discounts, item refunds, missing and zero costs, currencies and unpaid orders. [Operation tests](../../packages/core/tests/order-administration.test.ts) cover staff authorization and per-order access. The host must enforce tenant-scoped discovery and authorization. Representative host and released-artifact verification remain open. This increment leaves REP-04 and M08 incomplete.

The starter exposes the staff report through the CMS AdminShell and navigation.
It accepts a store-local date range and shows currency-separated sales, costs,
profit and missing-data counts. An unavailable amount is never displayed as zero.
A known cost remains visible when only the sales snapshot is missing. Pending,
unknown, marketplace or unallocated refunds prevent a remaining-cost claim.
The screen uses the authenticated staff operation and private response headers.

[Screen tests](../../packages/starter/tests/order-profit-report-screen.test.tsx)
cover incomplete data, unavailable reports and the initial date prompt.

The starter also downloads the authorized currency totals as CSV in minor units.
Missing amounts are empty cells, and text cells are protected against spreadsheet
formula interpretation. This is a bounded summary export, without order details.

Run `pnpm --dir packages/starter profit:verify-host` after building the core.
The [CMS host check](../../packages/starter/scripts/verify-order-profit-report-host.mjs)
uses a disposable PGlite store and the starter order authorization and discovery
callbacks. It checks staff and guest access, date boundaries, missing sales
and retained costs. It does not establish production or multi-tenant host behavior.
