# Store settings areas

ORD-015 compares the starter's Store setup directory with the [WooCommerce settings areas](https://woocommerce.com/document/configuring-woocommerce-settings/) at the approved 11.4.1 baseline.

| Area                       | Supported destination or boundary                                                                                                                             |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| General and products       | Store profile, selling countries, currency presentation, units and catalog settings use existing TanCommerce screens. Product authoring uses CMS collections. |
| Tax, shipping and payments | Existing tax screens, CMS shipping collections, offline payment settings and read-only provider checks.                                                       |
| Accounts and privacy       | Guest checkout and checkout privacy notice. The host owns identity and retention policies.                                                                    |
| Email                      | Sender identity. The host supplies delivery through the mail adapter.                                                                                         |
| Integrations and advanced  | Payment connection checks are available. General integration and advanced editors are unavailable in this starter. Deployment remains host owned.             |

Run the starter store setup screen tests to verify accessible links, destinations and the restricted-session route. Each destination enforces its own permissions. Host role matrices and released-consumer verification remain open. The directory does not establish complete settings parity.
