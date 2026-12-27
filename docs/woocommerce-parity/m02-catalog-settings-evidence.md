# Catalog display and measurement settings

CAT-009 compares the [WooCommerce 11.4.1 products settings](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/includes/admin/settings/class-wc-settings-products.php)
and [Products Settings guide](https://woocommerce.com/document/configuring-woocommerce-settings/products/).
The guide describes measurement units, placeholder images, cart redirection
and AJAX addition. The 11.4 release also uses theme Global Styles for cart
and checkout controls. Source checked 2026-12-28.

TanCommerce owns measurement and cart contracts. CMS staff operations store
private settings and enforce authorization and revision checks. The starter
uses native CMS media selection and theme tokens for its staff screens.
The host supplies media visibility, storefront styling and route placement.

| Scenario                                                             | Evidence                                                            |
| -------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Staff changes weight and dimension units                             | `weight-unit-settings.test.ts`, `checkout-dimensions.test.ts`       |
| Shipping quotes use the saved measurements and units                 | `checkout-weight-shipping.test.ts`, `checkout-dimensions.test.ts`   |
| A product image takes precedence over the configured fallback        | `placeholder-image.test.ts`, `product-image.test.ts`                |
| Cart updates use server-authoritative quantities and report failures | `cart.test.ts`, `cart-quantity.test.ts`                             |
| CMS staff save settings through the built host                       | Starter weight-unit and placeholder-image host verification scripts |

The local evidence covers the listed scenarios. Unit changes reinterpret
existing values without converting them. The starter uses progressive
enhancement for cart additions and a checkout review route for ordinary
forms. Merchant-configurable redirect and AJAX preferences remain open.
Theme equivalence, external host media and released-consumer verification
remain open. The setting does not supply WooCommerce default artwork.
