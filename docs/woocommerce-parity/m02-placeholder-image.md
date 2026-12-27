# Store product placeholder image

[WooCommerce's placeholder image guidance](https://woocommerce.com/document/change-the-placeholder-image/)
describes a store fallback for products without an image. Reference baseline
11.4.1, checked 2026-12-27.

TanCommerce stores a private CMS media path in store settings. CMS staff select
it using the native media field. The starter displays the fallback in catalog,
product, taxonomy and cart views. Product images retain precedence. The fallback
is separate from the product image in the catalog contract so social metadata
does not treat it as a product photograph.

The setting accepts CMS media paths only. It does not verify media existence or
public availability. Hosts must supply publicly readable media. Other themes
must consume the optional placeholder field. The WooCommerce default artwork,
external image URLs and media-library migration are outside this slice.

Local tests cover staff access, invalid input, stale writes, clearing and image
precedence. The built-package CMS HTTP check runs with
`pnpm --dir packages/starter placeholder-image:verify-host` using simulated
staff authentication. Browser media selection and production host verification
remain open.
