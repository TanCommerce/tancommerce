# Store visibility policy

The [WooCommerce site visibility settings](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/includes/admin/settings/class-wc-settings-site-visibility.php) and [Coming Soon module](https://github.com/woocommerce/woocommerce/tree/11.4.1/plugins/woocommerce/src/Internal/ComingSoon) are the comparison for INT-15. This slice adds a CMS-managed policy and a server-side decision contract.

CMS staff can read and save the policy using the store visibility operations. Saves require the current revision. The default is public. A corrupt or unavailable policy fails the decision request, and a failed preview authorization never grants access.

Hosts must call `evaluateStoreVisibility` before serving storefront pages and their corresponding public APIs, including direct product, cart and checkout routes. Classify non-commerce content as `site` and commerce routes as `commerce`. A site-scoped policy applies to both. The preview callback must verify a trusted server-side staff identity for that request. Apply the returned private, no-store directive to both preview and denied responses. A null cache directive leaves the host's existing caching policy unchanged.

Keep authenticated administration, sign-in and verified provider callbacks available through separately authorized routes. Ensure caches cannot serve previously public responses after a policy change. Test direct API access, client navigation, preview authorization, invalid settings and cache invalidation in the deployed host.

The starter supplies a CMS-themed administration screen and TanStack Start request middleware. Its public routes are commerce routes, so both scopes restrict the same requests in this starter. Restricted requests require a verified CMS staff session, except signed provider callback routes, whose handlers still validate signatures. Preview responses are private and non-cacheable. Other hosts must install their own route and API enforcement.

The built starter host check verifies public access, restricted page and direct API denial, cache headers, and callback routing against isolated storage. Authenticated preview requires a configured host identity provider and remains a host verification gate. CDN cache invalidation and client-side data already delivered before a policy change also require host review. Full site-visibility parity remains unclaimed.
