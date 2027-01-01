# M13 product sales background CSV export

## Reference and scope

The comparison baseline is WooCommerce 11.4.1 at tag commit
`1a45846da638c3de37a684554d5331a704df73e1`. WooCommerce released 11.4.1 as stable on 2026-12-17. The
current official [WooCommerce Analytics guide](https://woocommerce.com/document/woocommerce-analytics/)
was checked on 2027-01-01. It says a table export downloads immediately when
the rows fit on one page; a multi-page export runs as a background job, emails
the requesting account a download link, and keeps that link usable for one
week. The report table offers a default page size of 25 and selectable page
sizes.

This increment applies that delivery behavior to the existing product sales
report. Existing filters, sorting, row grouping, date basis, refund
attribution, completeness metadata, formula-safe CSV serialization and the
5,000-row safety cap stay authoritative. Exports at or below the current table
page size remain direct downloads. Multi-page exports are queued and emailed.
Rows above the existing 5,000-row cap remain explicitly unsupported and do
not produce partial files.

## Ownership and dependencies

- `tancommerce` owns the durable private export job, staff-authorized operations,
  report data generation, expiry, retry state and scheduled processing.
- `@tancommerce/starter` owns the report screen status and download handoff
  through the host's existing CMS-authenticated admin route. Its
  `starterOrderAdministrationWithBackgroundExport` adapter requires an
  explicit host staff-session resolver and is not enabled by the standalone
  starter's default CMS setup.
- TanStack CMS supplies private system collections, server operations,
  scheduled event handlers and storage transactions. The feature adds no CMS
  API or CMS route changes.
- The host owns current staff identity resolution, tenant-scoped order
  discovery and authorization for scheduled work, an absolute URL builder for
  the authenticated report page, and a configured mail adapter. Existing
  request-bound authorization callbacks alone are not sufficient for a
  scheduler with no incoming staff request. The current TanStack CMS pin only
  resolves a request's session; it does not expose a safe API to resolve an
  arbitrary user's current session from a stored user ID. A host must supply
  that resolver using its own auth provider.
- The product sales CSV slice in [m13-product-sales-csv.md](./m13-product-sales-csv.md)
  is the serializer and direct-download dependency. This increment does not
  change the checkout, payment-provider or active marketplace specifications.

TanStack CMS integration follows its [events and hooks contract](https://github.com/TanStack/cms/blob/main/docs/architecture/events-and-hooks.md),
[actor model](https://github.com/TanStack/cms/blob/main/docs/architecture/actors.md),
[storage seam](https://github.com/TanStack/cms/blob/main/docs/architecture/storage.md),
and [package route integration](https://github.com/TanStack/cms/blob/main/docs/architecture/routes-in-a-package.md).
The host admin page remains the delivery surface; the job CSV is not written to
public CMS media or a public collection.

## Acceptance scenarios

| ID     | Scenario                                                                                                                                                | Required outcome                                                                                                                                                                                                          |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PSE-01 | Staff exports a report with no more rows than the current table page size.                                                                              | The browser receives the existing complete CSV directly; no job or email is created.                                                                                                                                      |
| PSE-02 | Staff exports a report spanning multiple table pages while job processing, staff re-resolution, URL and mail configuration are available.               | One durable job is queued; the report screen states that email delivery is pending; the worker builds all filtered and sorted rows; the requesting staff account receives an authenticated report link.                   |
| PSE-03 | The requester opens the link while signed in as that requester before expiry.                                                                           | The same complete CSV downloads; repeat downloads work until seven days after job completion.                                                                                                                             |
| PSE-04 | Another staff user, a shopper, an agent, an API key, a staff session scoped away from orders, or a user from another tenant requests job status or CSV. | The operation denies access or returns the same not-found result; no job metadata or CSV is disclosed.                                                                                                                    |
| PSE-05 | The requester's CMS staff access has been revoked before processing or download.                                                                        | The worker does not use stored role claims; current host identity resolution fails closed, and download is denied.                                                                                                        |
| PSE-06 | A request filter, host order page or order authorization check fails during processing.                                                                 | The job never publishes partial CSV; it records a retryable or terminal failure without exposing order/customer/provider data.                                                                                            |
| PSE-07 | The scheduler invokes processing concurrently or retries after interruption, or the client repeats a request with the same request ID.                  | A durable claim/lease prevents concurrent processing of one job; a store-and-requester-scoped key returns the existing job for identical filters and rejects changed filters; email retries use the same idempotency key. |
| PSE-08 | A report has more than 5,000 matching rows, or the required host/mail configuration is absent.                                                          | No truncated CSV or insecure fallback is returned. The staff UI gives a specific unsupported/configuration outcome.                                                                                                       |
| PSE-09 | A completed link is used after seven days.                                                                                                              | The operation returns an expired/unavailable result and does not return CSV bytes.                                                                                                                                        |
| PSE-10 | Product labels or report values contain spreadsheet formulas or sensitive order data.                                                                   | Existing formula neutralization remains applied and CSV contains no order IDs, customer details, provider references or refund-ledger identifiers.                                                                        |

## Task sequence

- [x] T001 Add focused core tests for authorization configuration, requester
      binding, job state and expiry.
- [x] T002 Add host callbacks for scheduler-safe staff-session re-resolution,
      tenant-authorized order discovery and per-order authorization; add a starter
      implementation and callback tests.
- [x] T003 Add the private durable CMS job collection and trusted enqueue,
      claim, retry, completion and expiry transitions.
- [x] T004 Add the staff operations for requesting, polling and retrieving an
      export; reuse the current report builder and CSV serializer.
- [x] T005 Register the processing/expiry handler with the native CMS scheduler
      and deliver the authenticated report URL through the injected mail adapter.
- [x] T006 Update the starter report screen to choose direct download for a
      single page and background delivery for multiple pages, and cover failure
      and expired states.
- [x] T007 Record focused, workspace, host and hosted evidence and list all
      remaining row-limit and provider/host limitations without making an M13 or
      WooCommerce parity claim.

## Evidence status

| Stage                  | Status                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Specified              | Acceptance scenarios above; WooCommerce Analytics guide checked 2026-12-23.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Implemented            | Core system collection, authenticated operations, native cron handler, retry/lease state, mail notice and starter report UI are implemented.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Locally verified       | On 2026-12-23, `vp run ready` passed: workspace check/hygiene and all package suites (core 1,060 passed/24 skipped; create 14/14; starter 336 passed/1 skipped; Paystack 60/60; Flutterwave 56/56; min-max has no test files). `sh scripts/verify.sh docs` passed typecheck, tests and build. `vp run -r --concurrency-limit 1 build`, `vp run test:publint`, and `vp run test:dts` passed. Focused M13 core and starter tests passed 73/73 and 19/19. Cases cover concurrent claims, requester and order-scope isolation, staff revocation, expired-link/mail retry behavior, stable mail idempotency, incomplete-report visibility and report CSV privacy. |
| Provider/host verified | The test host adapter exercised session re-resolution, tenant order listing and per-order authorization. No external host/auth provider or mail service was exercised. The standalone starter does not enable background export until a host supplies current staff-session resolution.                                                                                                                                                                                                                                                                                                                                                                      |
| Hosted CI              | PR [#294](https://github.com/TanCommerce/tancommerce/pull/294) passed its required checks on head `ec70f99608fc6cb28e68475f12182d0952a09238`, including both core shards, workspace verification, PostgreSQL quantity concurrency, docs, Changesets, readiness, CodeQL, analysis, and Actions security.                                                                                                                                                                                                                                                                                                                                                      |
| Merged                 | Merged to `origin/main` by PR [#294](https://github.com/TanCommerce/tancommerce/pull/294) on 2026-12-23 as `42162adc787ca887e397d8725d077cd5610bb94b`. Post-merge CI [51249874700](https://github.com/TanCommerce/tancommerce/actions/runs/51249874700), CodeQL [51249874413](https://github.com/TanCommerce/tancommerce/actions/runs/51249874413), Actions security [51249874268](https://github.com/TanCommerce/tancommerce/actions/runs/51249874268), and Release workflow [51251403252](https://github.com/TanCommerce/tancommerce/actions/runs/51251403252) passed. The Release workflow passing does not establish package publication.                |
| Released               | Not established.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |

## Known limits

- The existing 5,000-row synchronous builder cap remains in force inside the
  worker. Results above it still need a separately designed streaming/storage
  path and are excluded from this slice's parity claim.
- Product exports use the product-report URL callback. Category background
  exports use an optional category-report URL callback and are tracked in
  [M13 category CSV evidence](./m13-category-report-csv.md). Download reports
  and other report CSV exports retain their documented synchronous behavior
  and gaps.
- A CMS-authenticated report page differs from WooCommerce's emailed link if
  WooCommerce permits a recipient to download without an active staff login;
  this authorization detail must be verified against an executable WooCommerce
  11.4.1 reference before claiming equivalent link behavior.
- Job delivery requires a scheduler that runs CMS cron handlers and an
  idempotency-aware mail adapter. Hosts must set `TANCOMMERCE_APP_ORIGIN` to an
  absolute HTTPS origin and opt in through the starter adapter with a current
  session resolver. Without those pieces, direct single-page CSV works and the
  UI explains that multi-page delivery is not configured. Those host/provider
  observations are separate from local tests and hosted CI.
- No external mail, production account, large-store performance, deployment or
  released package behavior is claimed by this specification.
