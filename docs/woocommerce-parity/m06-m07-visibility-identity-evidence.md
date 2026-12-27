# Store visibility and guest checkout evidence

INT-15 compares the [WooCommerce visibility settings](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/includes/admin/settings/class-wc-settings-site-visibility.php).
ORD-004 covers the guest portion of the [account and privacy settings](https://woocommerce.com/document/configuring-woocommerce-settings/accounts-and-privacy/).

TanCommerce owns the visibility and checkout policy contracts. CMS staff
manage private settings through authorized operations. The starter applies
visibility middleware and the checkout policy. The host owns shopper identity,
staff authentication, non-commerce routes and cache invalidation.

| Scenario                                                              | Evidence                                                     |
| --------------------------------------------------------------------- | ------------------------------------------------------------ |
| Invalid visibility policy and unauthorized settings changes fail      | `store-visibility.test.ts`                                   |
| Direct storefront and API requests respect the visibility policy      | `store-visibility-paths.test.ts` and built host verification |
| Guest checkout can be disabled and account checkout remains available | `guest-checkout-settings.test.ts`                            |
| A policy change blocks new payment initiation for a guest             | `guest-checkout-settings.test.ts`                            |

The built starter host checks are available through
`vp run --filter @tancommerce/starter verify:store-visibility-host` and
`vp run --filter @tancommerce/starter guest-checkout:verify-host`.
See the linked row evidence for precise exclusions. Account registration,
privacy erasure and retention, production identity, authenticated preview,
cache invalidation and released-consumer behavior remain open.
