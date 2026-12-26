# Store visibility policy

The [WooCommerce site visibility settings](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/includes/admin/settings/class-wc-settings-site-visibility.php) and [Coming Soon module](https://github.com/woocommerce/woocommerce/tree/11.4.1/plugins/woocommerce/src/Internal/ComingSoon) are the comparison for INT-15. This slice adds a CMS-managed policy and a server-side decision contract.

CMS staff can read and save the policy using the store visibility operations. Saves require the current revision. The default is public. A corrupt or unavailable policy fails the decision request, and a failed preview authorization never grants access.

Hosts must call `evaluateStoreVisibility` before serving storefront pages and their corresponding public APIs, including direct product, cart and checkout routes. Classify non-commerce content as `site` and commerce routes as `commerce`. A site-scoped policy applies to both. The preview callback must verify a trusted server-side staff identity for that request. Apply the returned private, no-store directive to both preview and denied responses. A null cache directive leaves the host's existing caching policy unchanged.

Keep authenticated administration, sign-in and verified provider callbacks available through separately authorized routes. Ensure caches cannot serve previously public responses after a policy change. Test direct API access, client navigation, preview authorization, invalid settings and cache invalidation in the deployed host.

The starter and other hosts still need route-level enforcement and an administration screen. Saving the policy alone does not close storefront routes. No site-visibility parity claim is made until those host checks pass.
