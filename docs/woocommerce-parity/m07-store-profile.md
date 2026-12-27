# M07 store display name

The [WooCommerce general settings guide](https://woocommerce.com/document/configuring-woocommerce-settings/general/)
was checked on 2026-12-26 against the approved 11.4.1 baseline. This slice covers
the public storefront identity only. WooCommerce's store address, selling
regions, default customer location and currency options remain separate
capabilities. The existing tax settings own the tax address.

CMS staff with the relevant store settings permissions can edit the name in
Store setup or at `/admin/store-profile`. Core stores it in the private
`store_settings` collection and exposes only the validated name through a
public operation. The starter displays it in the storefront header and footer
after the browser loads. The catalog home page also reads the public name on the
server for its header, footer and social metadata. Category and tag collection
pages use the same name in the shared shell and social metadata. The fallback
is TanCommerce.

| Scenario                                                   | Expected result                                          |
| ---------------------------------------------------------- | -------------------------------------------------------- |
| No saved profile                                           | The storefront uses TanCommerce.                         |
| Staff save a valid name                                    | The public projection and storefront show the new name.  |
| Two staff save the same revision                           | The later save returns a conflict.                       |
| A shopper or restricted staff session attempts a write     | The operation denies access without changing the record. |
| An empty, oversized or control-character name is submitted | Validation rejects the request.                          |

CMS operation tests and starter screen and shell tests provide local evidence.
After building, run `cd packages/starter && node scripts/verify-store-profile-host.mjs`
to verify the built CMS HTTP handler against local PGlite with a test staff identity.
A representative host, server-rendered branding on remaining routes, locale and
currency settings, a resumable wizard and released artifact verification remain
open. This does not close M07 or core parity.
