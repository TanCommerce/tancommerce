# M02 category and tag preview pages

The starter exposes `/collections/category/$slug` and `/collections/tag/$slug` using the public CMS catalog. The shop links to unique published taxonomy slugs. Unknown, duplicate and unsupported slugs return 404. Results use the same catalog filtering and tax price presentation as the shop. Pagination retains the selected taxonomy.

The page emits Open Graph and Twitter metadata using the taxonomy name and the dedicated canonical path. Query credentials and pagination are omitted from the canonical URL. Slugs support letters, numbers and hyphen-separated words. The host can set `TANCOMMERCE_SITE_ORIGIN` for the public origin.

On 2026-12-26 the built starter was exercised against an isolated PGlite database with one published category, tag and product. Both routes returned the product and Open Graph metadata, the category response omitted a supplied token, and an unknown category returned HTTP 404. Focused tests cover slug validation, ambiguity and metadata. Independent host and released-artifact verification remain open. Product gallery and brand preview metadata remain outside this slice.
