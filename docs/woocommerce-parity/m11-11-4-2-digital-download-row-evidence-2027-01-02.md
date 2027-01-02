# M11 digital-download core row evidence

**Observed:** 2027-01-02  
**Reference:** WooCommerce 11.4.2, release commit `be97282db145812d98dc439275117fd295b496bc`  
**Evidence class:** local source and test evidence only

The WooCommerce product documentation describes downloadable files, per-product
download limits and expiry. Unless also marked virtual, a downloadable product
can still require shipping. Store settings separately govern delivery method,
login restrictions, access after payment, secure filenames, and approved
download directories. Orders with only virtual and downloadable products can
move directly to Completed. The details below compare the TanCommerce behavior
present on the tested revision with those reference capabilities.

| Row    | Local evidence                                                                                                                                                                                                                                                                                                                   | Covered behavior                                                                                                                                                                                                                                                                                                                                          | Remaining gap                                                                                                                                                                                                                                                                                                                                                                            |
| ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| DIG-01 | `packages/core/tests/digital-download.test.ts`; `packages/starter/tests/private-download-delivery.test.ts`; `packages/starter/tests/private-download-upload.test.ts`                                                                                                                                                             | Captured Stripe and independently verified provider settlements issue private grants. The owner can list and consume a grant. Foreign order and shopper access is denied. Marketplace checkout containing downloads is explicitly rejected.                                                                                                               | Only the local Stripe fixture and provider fixture are exercised. Configurable WooCommerce processing-versus-completed timing, login-required setting, all supported payment providers, independent host identity, and released behavior remain unverified or unsupported.                                                                                                               |
| DIG-02 | `packages/core/tests/digital-download.test.ts`; `packages/core/tests/download-quantity.test.ts`; `packages/core/tests/download-refund-policy.test.ts`; `packages/core/tests/admin-download-access.test.ts`; `packages/starter/tests/private-download-delivery.test.ts`; `packages/starter/tests/private-download-upload.test.ts` | Grant expiry and exhaustion, private metadata, unknown or foreign grants, revoked grants, refund-attributed access, storage failure, public-media rejection, path-like filenames, cross-origin and unauthenticated upload, and concurrent single-use consumption have local negative-case coverage. Asset identifiers do not appear in shopper responses. | TanCommerce uses a private CMS media adapter and opaque grants. WooCommerce Force Downloads, X-Accel-Redirect/X-Sendfile and Redirect only modes are not equivalent adapters. Approved download-directory policy, login-required setting, partial/ranged download counting, open-in-browser behavior, WooCommerce email delivery and released-host storage behavior are not established. |

## Acceptance observations

- A foreign shopper receives not-found behavior for a grant, while the owner
  receives the private bytes only after the CMS media adapter reports storage.
- A public media URL for the object is rejected. An adapter failure returns an
  unavailable response without exposing the storage location.
- Grant creation is covered after a captured Stripe webhook and after local
  provider reconciliation reports paid. This does not establish a successful
  external provider transaction or webhook delivery.
- Download limits and expiry are stored on the private grant. Concurrent
  consumption is guarded by the expected count so only one request consumes a
  remaining one-use grant.
- Full refund or cancellation denies access. A partially refunded order retains
  only downloads whose line-level attribution remains valid. The tests do not
  establish provider refund readback or marketplace recovery.
- Authorized staff can revoke or restore an existing order-linked grant. That
  operation does not reset its limit or expiry, and exhausted grants cannot be
  restored by the tested path.

## Claim boundary

Both rows are assessed as `bounded_local_evidence`. This is an implementation
and local-test observation. It is not provider/host verification, released
artifact verification, or a WooCommerce parity claim. Host-owned identity and
private object delivery remain integration boundaries. Marketplace digital
products are explicitly unsupported by the current checkout slice.

## References

- [WooCommerce virtual and downloadable products](https://woocommerce.com/document/managing-products/virtual-downloadable/), reviewed 2027-01-02.
- [WooCommerce downloadable product settings](https://woocommerce.com/document/configuring-woocommerce-settings/products/), reviewed 2027-01-02.
- [WooCommerce digital/downloadable product guide](https://woocommerce.com/document/digital-downloadable-product-handling/), reviewed 2027-01-02.
- [WooCommerce approved download directories](https://woocommerce.com/document/approved-download-directories/), reviewed 2027-01-02.
- [WooCommerce 11.4.2 download handler](https://github.com/woocommerce/woocommerce/blob/11.4.2/plugins/woocommerce/includes/class-wc-download-handler.php).
- [WooCommerce 11.4.2 order download access](https://github.com/woocommerce/woocommerce/blob/11.4.2/plugins/woocommerce/includes/class-wc-order.php).
- [WooCommerce 11.4.2 order permission creation](https://github.com/woocommerce/woocommerce/blob/11.4.2/plugins/woocommerce/includes/wc-order-functions.php).
- [WooCommerce 11.4.2 product download settings](https://github.com/woocommerce/woocommerce/blob/11.4.2/plugins/woocommerce/includes/admin/settings/class-wc-settings-products.php).
