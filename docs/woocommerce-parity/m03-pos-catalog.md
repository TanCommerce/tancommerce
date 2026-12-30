# POS catalog lookup

The [WooCommerce mobile POS guide](https://woocommerce.com/document/woo-mobile-app-point-of-sale-mode/)
and [POS barcode guide](https://woocommerce.com/document/point-of-sale-mode-barcode-scanning/)
were checked on 2026-12-28 for POS-01. The guides describe independent POS
visibility and barcode lookup. SKU search and barcode scanning are separate.

The CMS product editor exposes **Show in point of sale**. Existing products
default to visible. A product can remain available online while hidden from
POS, and online catalog visibility does not determine POS visibility. The
variant editor accepts an optional numeric GTIN-8, GTIN-12, GTIN-13 or GTIN-14.

Authorized CMS staff can call the GET operations
`tancommerceSearchPosCatalog` with `query` and optional `limit` (1–50), and
`tancommerceScanPosBarcode` with `barcode`. Search returns bounded results
and a `hasMore` flag. Scan returns `matched`, `not_found` or `ambiguous`.
Only published simple and variable products and their published, valid active
variants without effective download files are returned. Virtual products and
virtual variations are supported. The
[POS configuration guide](https://woocommerce.com/document/woocommerce-pos-configuration-troubleshooting/)
lists virtual products as supported and downloadable products as excluded.
The guide was checked on 2026-12-30. Prices and stock availability are derived on the server.
The lookup fails if either published collection exceeds 5,000 records.

Run `vp test --maxWorkers=2 packages/core/tests/pos-catalog.test.ts` and the
transport parity test. These exercise CMS authorization, independent visibility,
unpublished and unsupported products, invalid scans and duplicate barcodes.

This is a catalog lookup only. A lookup result is not permission to sell.
POS checkout must revalidate visibility, price and stock at the time of sale.
Device scanning, barcode checksum validation, custom product types, cashier
capabilities, offline operation and payment integration remain unverified.
The CMS integration test `pos-virtual-products.test.ts` covers virtual and
physical variations, cash completion, shared stock and exclusion of downloads
from search, scan and checkout.

[POS variation choices](./m03-pos-variation-choices.md) expose published attribute terms and recheck selected wildcard precedence before sale.
