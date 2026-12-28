# M02 variation media

The [WooCommerce variation gallery advisory](https://developer.woocommerce.com/2026/05/19/bringing-variation-galleries-into-core/)
and [variable product guide](https://woocommerce.com/document/variable-product/)
describe a primary variation image and ordered galleries that change when a
shopper selects a variation. The comparison baseline is WooCommerce 11.4.1,
reviewed 2026-12-28.

CMS staff can author a variation image and gallery using the native image and
array fields. TanCommerce returns the media on published product detail reads
and keeps it out of catalog listings. Raw variant fields remain staff-only.
The starter displays the matching variation gallery after server-side
selection resolution. It retains the product image when no variation media
is available and ignores stale selection responses. Gallery thumbnails
preserve order and support keyboard activation.

Local evidence lives in
`packages/core/tests/catalog-variation-media.test.ts`,
`packages/starter/tests/variation-gallery.test.tsx` and
`packages/starter/tests/variation-selection.test.tsx`. The core test covers
published detail, draft parents and public field access. The starter tests cover
gallery order, fallback, selection changes and stale responses.

This is bounded evidence for CAT-004 and CAT-005. Independent host and
published-artifact verification remain open. The starter's direct variation
cards also display the configured media. Full variation editing and all
third-party media integrations remain outside this verification.
