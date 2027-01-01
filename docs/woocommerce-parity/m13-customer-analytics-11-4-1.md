# M13 WooCommerce 11.4.1 Customers Analytics gap assessment

## Reference baseline

The comparison target is WooCommerce 11.4.1, tag commit `1a45846da638c3de37a684554d5331a704df73e1`, observed on 2027-01-01. The [official Customers Report guide](https://woocommerce.com/document/woocommerce-analytics/customers-report/) describes a customer-record view for registered customers and guests. Guest orders with the same email address are associated with one customer record. The table and filters cover identity, location, registration and last-active dates, order count, total spend, average order value, username and role. Customer views can be searched, filtered, sorted, compared as a single customer, and exported to CSV. Larger exports are prepared in the background.

The tagged 11.4.1 [Customers controller](https://github.com/woocommerce/woocommerce/blob/1a45846da638c3de37a684554d5331a704df73e1/plugins/woocommerce/src/Admin/API/Reports/Customers/Controller.php) exposes username as a read-only report field, supports username search and sorting, and defines username filters. The [Customers data store](https://github.com/woocommerce/woocommerce/blob/1a45846da638c3de37a684554d5331a704df73e1/plugins/woocommerce/src/Admin/API/Reports/Customers/DataStore.php) selects username, joins customer lookup and order statistics, and supports identity, spend, order count, location, and user-type filtering. This 11.4.1 target includes behaviors beyond the TanCommerce account-versus-guest order-count report.

## Current TanCommerce evidence

The existing [customer order classification report](./m13-customer-orders-report.md) counts eligible account, guest, and unclassified orders by store-local placement date. It deliberately returns aggregate counts without customer identifiers. The order collection stores `customerEmail` and `shopperKind`, but no customer relation or checkout-time user ID. The optional `customer` collection stores email, name, and Stripe customer ID, and is not enabled in every store configuration. Customer addresses are separate private records. These structures do not establish WooCommerce-style merging of guest orders by email, historical registered-user association, or the full Customers Analytics fields.

## Acceptance requirements for a later customer-report implementation

| Scenario                                                                                                               | Required result                                                                                                                                      |
| ---------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| A guest places multiple orders with the same normalized email address.                                                 | The selected identity policy groups those orders consistently and documents normalization, case handling, and privacy boundaries.                    |
| A registered shopper places an order and later changes profile details.                                                | The report applies the declared snapshot or current-profile policy without silently changing historical attribution.                                 |
| Staff requests customer identity, location, activity, registration, order-count, spend, average-value, or role fields. | Only fields supported by recorded data are returned. Missing values remain unknown or empty, never guessed.                                          |
| A shopper, agent, API key, or staff member outside the authorized tenant requests the report or CSV.                   | Access is denied before private customer records are disclosed.                                                                                      |
| Staff searches, filters, sorts, or combines conditions.                                                                | The result follows explicit all/any semantics, bounded pagination, stable sorting, and tenant isolation.                                             |
| A customer CSV is generated.                                                                                           | It exports only authorized rows and selected view data, protects spreadsheet formulas, and uses a private retryable download flow for large results. |
| A customer identity is deleted, merged, or no longer resolvable.                                                       | The report follows an explicit privacy and retention policy and does not leak stale identifiers or re-identify deleted guests.                       |

## Ownership and open design

The core report operation and its private data contract belong in `tancommerce`. The starter should render the report through TanStack CMS's native admin shell, table, request, and theme provisions. CMS owns staff identity and authorization. The boundary for canonical customer identity remains unresolved between the host identity system and TanCommerce's existing private customer collection. WordPress user records, roles, and lookup tables do not belong in core. A customer identity model, guest-merge policy, retention behavior, and visible-field set need explicit decisions before implementation is claimed.

## Evidence state and parity limitation

| Stage                  | State                                             | Evidence                                                                                                                                                 |
| ---------------------- | ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Specified              | Partial                                           | WooCommerce 11.4.1 official documentation and tagged source behavior are recorded above. TanCommerce ownership and privacy-policy decisions remain open. |
| Implemented            | Not established                                   | The existing report is an order-classification aggregate. No full customer analytics entity or report is established.                                    |
| Locally verified       | Not established for customer analytics            | Tests for account/guest order counts do not establish customer records, guest merging, identity fields, filters, or customer export.                     |
| Provider/host verified | Not established                                   | No representative host identity adapter, privacy flow, or tenant-isolated customer report was exercised.                                                 |
| Merged                 | Existing bounded order-classification report only | PR #220 merged the order-count report. It does not close Customers Analytics parity.                                                                     |
| Released               | Not established                                   | No released customer analytics artifact is verified.                                                                                                     |

This gap remains required under REP-03 and blocks M13 and the M08 core parity claim. It is separate from provider payment verification and from selected extension parity.
