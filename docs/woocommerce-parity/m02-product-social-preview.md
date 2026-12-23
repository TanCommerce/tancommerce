# M02 product social previews

## Reference and boundary

The comparison uses [WooCommerce 11.4.1 product Open Graph tags](https://github.com/woocommerce/woocommerce/blob/1a45846da638c3de37a684554d5331a704df73e1/plugins/woocommerce/src/Internal/StructuredData/ProductOpenGraphTags.php),
checked on 2026-12-23. Its product page emits Open Graph metadata and a Twitter
card. It also supports galleries, price and sale metadata, brand, and ratings.

The reference starter owns its product-page metadata. It uses the public catalog
projection and TanStack Router's native route head support. Hosts using their
own storefronts choose their own metadata and canonical URLs. The core catalog
does not prescribe a storefront or expose unpublished records for this purpose.
Set `TANCOMMERCE_SITE_ORIGIN` to the public origin when running behind a proxy.
Without it the starter uses the request origin, which requires the host to
validate incoming host and proxy headers.

## Acceptance and limits

| Scenario                                                                | Observable result                                                                                                                                                                                                     |
| ----------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Published product with a title, description and image                   | The product route emits the title, plain-text description, public product URL, image and image alt text, plus a large Twitter card.                                                                                   |
| Image missing or using an unsafe URL                                    | No image tag is emitted and the Twitter card uses the summary form.                                                                                                                                                   |
| Published product with public ratings enabled                           | A positive, valid rating summary emits the rating, scale and count. Disabled ratings are omitted.                                                                                                                     |
| Product variants are backordered or unavailable                         | The preview reports backorder when every purchasable variant explicitly shows it, or out of stock when none is purchasable. Ambiguous purchasable variants, grouped products and external products omit availability. |
| Product is unpublished or missing                                       | The public catalog lookup returns no product and the route returns 404.                                                                                                                                               |
| Request has query parameters or an internal server-function URL         | The preview URL uses the product route and configured public origin without request query data.                                                                                                                       |
| Configured origin or image URL has an unsupported scheme or credentials | The corresponding URL is omitted.                                                                                                                                                                                     |

The starter has one public product image. Gallery images, brand, price and sale
metadata, and shop/category/search previews remain open. Price tags require an
explicit product type and a safe decision about tax and shopper-specific pricing.
The public catalog does not distinguish silent backorders from in-stock items.
The implementation does not establish full WooCommerce social-preview parity.
Focused tests live in `packages/starter/tests/product-social-preview.test.ts`.
On 2026-12-23 the four focused tests, starter source typecheck, workspace
`vp check --fix`, and workspace build passed. A built starter with a seeded
product returned HTTP 200 and the expected Open Graph and Twitter tags in the
server-rendered HTML. The request query was absent from that HTML. The broader
standalone starter `tsc` invocation also included `demo-deploy` and reported
existing Cloudflare type errors there. The source-only check excluded that
separate deployment project.
Local build and tests do not establish independently hosted or released behavior.
