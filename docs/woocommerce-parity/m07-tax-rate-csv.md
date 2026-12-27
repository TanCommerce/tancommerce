# Tax-rate CSV administration

TAX-15 and TAX-16 compare the [WooCommerce 11.3.2 importer](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/admin/importers/class-wc-tax-rate-importer.php)
and [export handler](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/client/legacy/js/admin/settings-views-html-settings-tax.js#L356).
The [tax setup guide](https://woocommerce.com/document/setting-up-taxes-in-woocommerce/)
describes the merchant workflow. These are bounded inherited capabilities
within the 11.4.1 comparison.

Authorized CMS staff can preview a ten-column CSV, import validated rates
using an atomic storage transaction, and export published rates. The core
parser validates geography, class, priority and flags. Imports create new
records. Staff must review existing rates before importing to avoid duplicates.

Local tests cover round-trip fields, malformed rows, unauthorized and
cross-origin requests, rollback, unpublished records, spreadsheet formula
rejection and the starter preview and download controls. The importer limits
files to 1 MiB and 5,000 rows. Localized headings and unsupported values require
conversion. Independent host storage and released-artifact verification remain
open.
