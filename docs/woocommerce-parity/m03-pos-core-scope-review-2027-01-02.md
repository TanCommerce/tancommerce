# M03 POS rows are outside the WooCommerce core parity claim

Reviewed 2027-01-02 against the current selected-extension record and official
WooCommerce POS documentation.

The current extension-selection record names Product Vendors, Subscriptions,
Product Bundles, Product Add-Ons and Min/Max Quantities. POS is not among those
five selected extension targets. The seven `POS-01` through `POS-07` rows cover
the Woo Mobile app client, supported devices and operating systems, country and
currency eligibility, scanner/reader/printer hardware, in-person card tender,
and mobile receipt behavior. WooCommerce documents these requirements and
workflows in its mobile-app POS guides. They are not interchangeable with the
versioned WooCommerce core plugin catalog, cart and checkout contracts.

Accordingly, these rows remain visible in the candidate inventory, with their
existing TanCommerce evidence and gaps preserved, but are marked optional for
the WooCommerce core claim. They are not counted as selected extension parity.
Selecting POS later requires a separate explicit target decision and an
approved artifact/version inventory for the mobile app and its supported
provider/device combinations. This classification does not close or weaken any
of the core cart, checkout or inventory acceptance rows.

## References

- [Current selected extension targets](./extensions-current-listing.md)
- [Woo Mobile App POS mode requirements and supported outcomes](https://woocommerce.com/document/woo-mobile-app-point-of-sale-mode/)
- [WooCommerce POS overview](https://woocommerce.com/document/woocommerce-point-of-sale-pos-overview/)
- [WooCommerce POS configuration and device guidance](https://woocommerce.com/document/woocommerce-pos-configuration-troubleshooting/)
