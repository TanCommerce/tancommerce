# M02 product social previews

## Reference and boundary

The comparison uses [WooCommerce 11.4.1 product Open Graph tags](https://github.com/woocommerce/woocommerce/blob/1a45846da638c3de37a684554d5331a704df73e1/plugins/woocommerce/src/Internal/StructuredData/ProductOpenGraphTags.php),
checked on 2026-12-23. Its product page emits Open Graph metadata and a Twitter
card. It also supports galleries, price and sale metadata, brand, and ratings.

The reference starter owns product-page metadata and the catalog route's shop,
search, and taxonomy-filter metadata. It uses the public catalog projection and
TanStack Router's native route head support. Hosts using their own storefronts
choose their own metadata and canonical URLs. The core catalog does not
prescribe a storefront or expose unpublished records for this purpose. Set
`TANCOMMERCE_SITE_ORIGIN` to the public origin when running behind a proxy.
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
| Shop route has no filters                                               | The starter emits store title, description, canonical shop URL, hero image and Twitter large image card.                                                                                                              |
| Search query has markup or control characters                           | Search title, description, and canonical query contain sanitized plain text.                                                                                                                                          |
| Public category or tag filters are selected                             | The title and description use names resolved from the public catalog projection; selected filter values remain in the canonical URL.                                                                                  |
| Unknown category or tag identifiers are supplied                        | Unknown names are omitted from metadata, while validated filter state may remain in the canonical URL.                                                                                                                |

The starter product preview has one public product image. Gallery images,
brand, and sale-window date tags remain open. This candidate adds current and
standard price tags for a simple product with exactly one published variant,
using the starter's tax-presented public amount. Price tags are omitted when
the product type is unknown or ambiguous, the product has multiple variants,
or tax-adjusted display pricing is unavailable. Variable, grouped and external
products do not receive price tags. Scheduled sale dates remain omitted because
the product's store-local calendar dates are not converted into WooCommerce's
timestamp format. The public catalog does not distinguish silent backorders
from in-stock items.
Shop and search previews describe the starter's query-filter route; they do not
add dedicated category or tag paths. The implementation does not establish full
WooCommerce social-preview parity. Focused tests live in
`packages/starter/tests/product-social-preview.test.ts` and
`packages/starter/tests/catalog-social-preview.test.ts`. Product-page
server-render evidence and its limitations are recorded below. Catalog
metadata's current evidence is unit tests plus a successful starter build;
server-rendered catalog HTML, independently hosted behavior, and released
behavior remain unverified.

On 2026-12-23 the four product-preview tests, starter source typecheck,
workspace `vp check --fix`, and workspace build passed. A built starter with a
seeded product returned HTTP 200 and the expected Open Graph and Twitter tags
in server-rendered HTML. The request query was absent from that product HTML.
The broader standalone starter `tsc` invocation also included `demo-deploy`
and reported existing Cloudflare type errors there. The source-only check
excluded that separate deployment project. On 2026-12-24, the four catalog
preview tests and starter build passed. After seeding the isolated worktree's
local demo catalog, the built starter returned HTTP 200 for both `/` and
`/?q=ceramic&page=2&order=price-asc&token=secret`. Both responses contained
Open Graph title and URL plus a Twitter card; the search response contained
`Search: ceramic · Ceramic Studio`. Neither response leaked the `token` value,
and pagination was omitted from the canonical Open Graph URL. This verifies
the shop and search metadata in a local built server-rendered route. The demo
catalog has no category or tag fixture, so taxonomy-filter metadata has
unit-test evidence only. Independent host and released-artifact behavior
remain unverified.

## Price metadata acceptance

| Scenario                                                                 | Observable result                                                                                                                |
| ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| Simple product with one published variant and available tax presentation | `product:price:amount`, `product:price:currency`, `og:price:amount` and `og:price:currency` use the storefront-presented amount. |
| On-sale simple product with one published variant                        | Sale amount and currency are emitted; the regular amount is emitted as `og:price:standard_amount` and `og:price:amount`.         |
| Variable, grouped, external, unknown-type or multi-variant product       | No price metadata is emitted.                                                                                                    |
| Tax presentation is unavailable                                          | No price metadata is emitted, even though the page can still show entered prices with its warning.                               |

The core catalog projection identifies product type so the starter can avoid
representing a variable or grouped price as one product price. On 2026-12-24,
the catalog projection tests passed (9 tests), product-preview tests passed
(7 tests), and the built starter returned HTTP 200 with `product:price:amount`
and `og:price:amount` equal to `32.00` for the seeded simple coffee dripper.
Independent host and released-artifact verification remain outstanding.

The later [category and tag page slice](./m02-taxonomy-preview-pages.md) adds
dedicated starter routes and isolated server-render verification. The earlier
query-filter observations above remain scoped to those routes.

The [sale-date preview increment](./m02-sale-date-preview.md) adds active
store-local sale boundaries as UTC timestamps. The
[brand preview increment](./m02-brand-preview.md) adds tags for a single
published brand.
