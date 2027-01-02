# Downloadable product migration preview

The [WooCommerce downloadable product guide](https://woocommerce.com/document/digital-downloadable-product-handling/)
and [product REST controller](https://woocommerce.github.io/code-reference/files/woocommerce-includes-rest-api-controllers-version3-class-wc-rest-products-controller.html)
were reviewed on 2026-12-30 for the 11.4.1 comparison. The bounded product
download settings in this manifest are also accepted from 11.4.2 product
records. WooCommerce 11.4.2 does not change the product REST controller in the
tagged diff. Virtual shipping and download access are independent settings.

The current [WooCommerce REST API v3 customer downloads contract](https://github.com/woocommerce/woocommerce/blob/trunk/docs/apis/rest-api/v3/customers.mdx)
was reviewed on 2027-01-02. `GET /wp-json/wc/v3/customers/<id>/downloads`
returns order and product identity, file name, remaining downloads and expiry.
Its documented response also contains `download_url`, `order_key`, and a file
URL. Those values can grant access or disclose source storage locations, so a
migration manifest or report must omit them. The response contract has no
original grant limit or consumed-download count. TanCommerce cannot reconstruct
both `downloadLimit` and `downloadCount` exactly from the standard response.

Run `node scripts/woocommerce-parity/migration-downloads.mjs /protected/manifest.json`.
The manifest has `woocommerceVersion` set to `11.4.1` or `11.4.2` and a `rows`
array.
Each row contains `kind` (`product` or `variation`), `targetId`, `data` (the
authorized WooCommerce REST record) and `assets` (a map from each source
download ID to a host-owned private asset ID). The product case supports simple
products. For variations, independently verify the target variant's parent.

The tool returns proposed CMS fields for manual review. It preserves the
virtual flag, download names, limits and expiry. Blank and -1 limits map to
unlimited. A zero download limit blocks the preview because the target uses
zero for unlimited access. Zero expiry maps to no expiry. The
[11.4.2 permission code](https://github.com/woocommerce/woocommerce/blob/11.4.2/plugins/woocommerce/includes/wc-order-functions.php#L440-L460)
multiplies the limit by purchased quantity and starts expiry from completion
or the current date. The preview enables TanCommerce's per-unit limit option.
TanCommerce starts expiry after payment, and the report flags that difference
when expiry is set.
Missing, duplicate or URL-shaped asset mappings also block the entire batch.
Source file URLs are never fetched or included in the report.

Before applying fields in the authorized CMS editor, verify each source-to-target
identity, private asset ownership and delivery policy. Import the files through
the host's private media process first. Verify a paid checkout, denied access
for another shopper, expiry and exhausted limits on the target host. Keep the
manifest and output private. This preview does not create assets, write CMS
records, migrate historical entitlements or authorize cutover.

Historical permission planning is available through
`node scripts/woocommerce-parity/migration-download-entitlements.mjs /protected/manifest.json`.
This plan-only tool accepts a reviewed export for 11.4.1 or 11.4.2 with active
permission rows, consumed and remaining counts, absolute UTC expiry, verified
customer/order ownership, reviewed target order IDs, purchase quantities and
host-private asset mappings. The export contract is intentionally narrower
than the standard REST response. The standard response omits consumed count and
the original limit, so it cannot reconstruct the exact grant state by itself.

The planner rejects inactive or missing-file permissions, guest identity,
unverified or refunded orders, orphaned mappings, duplicate permission IDs,
conflicting per-file settings and malformed counts. Its output separates CMS
grant fields from source permission and ownership evidence. Grants remain
unpublished, and `canCutOver` stays false. The combined migration rehearsal can
compare this manifest with mapped source orders and customers, target order
payment and amount observations, ownership evidence, private target grant
records and order snapshots. Its `downloadEntitlements` check is opt-in and
fails closed when evidence differs. Neither tool writes CMS records,
authenticates the source export, proves ownership beyond supplied review
references, imports private assets, or grants production access. Before any
future apply path, reviewers must verify
the source export provenance, owner evidence, order/variant identity, file
presence, privacy policy and source timezone. WooCommerce notes that an
anonymized order can invalidate its download links, so an anonymized or
unverified customer cannot be granted access from the permission row alone.
See the official [WooCommerce download troubleshooting guidance](https://woocommerce.com/document/digital-downloadable-product-handling/).

The [product-settings tests](../../scripts/woocommerce-parity/migration-downloads.test.mjs)
cover physical and virtual downloads, variation mapping, redaction and rejected
inputs. The [historical permission tests](../../scripts/woocommerce-parity/migration-download-entitlements.test.mjs)
cover count arithmetic, unlimited grants, expiry, deterministic IDs, owner and
refund failures, private asset mapping, target grant and snapshot reconciliation,
and rejection of access-bearing fields.
A representative deployed host, licensed source export and provider/host
verification remain open.

On 2027-01-02, the following local CMS-backed entitlement and reporting tests
passed 32 tests across five files:

```sh
vp test packages/core/tests/digital-download.test.ts packages/core/tests/admin-download-access.test.ts packages/core/tests/download-quantity.test.ts packages/core/tests/download-report.test.ts packages/core/tests/download-report-csv.test.ts
```

These exercise private grant ownership, unpaid and expired denial, captured
Stripe and registered-provider settlement, download listing, partial-refund
retention, staff revoke/restore and regeneration, per-unit limits, and report
filters. They verify TanCommerce core behavior against local CMS storage. They
do not import historical WooCommerce permissions or verify a representative
host, provider account, licensed source export, or released consumer.

## Per-unit limits

The preview sets `downloadLimitPerUnit` on the product or variation. Checkout
multiplies a positive limit by the purchased quantity and freezes the result in
the order snapshot. Staff regeneration uses the original purchased quantity.
An effective limit above 100,000 blocks the operation. Zero remains unlimited
in TanCommerce, so a WooCommerce zero-download limit cannot be imported.
Existing products keep their per-file behavior unless the option is enabled.

The [quantity tests](../../packages/core/tests/download-quantity.test.ts) and
[staff regeneration test](../../packages/core/tests/admin-download-access.test.ts)
cover scaling, unchanged defaults, invalid values, bounds and regeneration.
