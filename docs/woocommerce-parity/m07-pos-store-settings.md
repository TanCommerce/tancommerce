# POS store identity and receipt policy

The [WooCommerce POS settings](https://woocommerce.com/document/configuring-woocommerce-settings/#point-of-sale-settings)
and [11.3.2 tagged settings](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/admin/settings/class-wc-settings-point-of-sale.php)
are the inherited reference for INT-14 in the 11.4.1 inventory.

CMS staff with access to store settings can use
`tancommerceGetPosStoreSettings` and `tancommerceSavePosStoreSettings` to manage
the physical store name, address, contact and receipt channel policy. Writes
require the current version and atomic storage. The settings remain private
and are independent of the public store profile.

POS receipt email and print-data operations require the corresponding enabled
policy. They use the current configured identity. Email uses the address
captured with the sale, and print-data retrieval returns the private store
identity to the authorized host. A disabled or unconfigured channel fails
explicitly. The host owns the physical printer and must honor the policy.

Run `vp test --maxWorkers=2 packages/core/tests/pos-store-settings.test.ts packages/core/tests/pos-history.test.ts`.
The tests cover staff authorization, validation, version conflicts, public
profile isolation, and disabled receipt channels.

These settings describe one physical store identity per CMS. Multiple
location-specific identities, sale-time identity snapshots, physical device
behavior and released-host verification remain open.
