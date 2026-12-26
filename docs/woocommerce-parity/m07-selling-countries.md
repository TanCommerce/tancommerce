# M07 selling countries

The [WooCommerce general settings guide](https://woocommerce.com/document/configuring-woocommerce-settings/general/)
and [11.4.1 checkout validation](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/includes/class-wc-checkout.php)
were checked on 2026-12-26. WooCommerce distinguishes allowed billing countries
from shipping countries. This slice implements the billing-country policy.
Shipping zones and carrier availability remain separate.

CMS staff can choose all countries, a list of allowed countries, or a list of
excluded countries at `/admin/selling-countries`. Core validates country codes
against its existing WooCommerce-derived country list and stores the policy
privately with a revision check. The starter prompts for a billing location
when a restricted checkout needs one. Core checks the location when pricing
and confirming, and records the confirmed country on the private checkout
attempt. Stripe, provider and offline payment initiation recheck that snapshot
against the current policy.

| Scenario                                                          | Expected result                                                                     |
| ----------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| No policy is saved                                                | Existing checkout behavior remains available.                                       |
| An allowed list is configured                                     | A missing billing country requires input and an excluded country cannot be quoted.  |
| An excluded list is configured                                    | Listed countries are rejected and other supported countries can be quoted.          |
| Policy changes after confirmation                                 | A new payment or offline order cannot start for a now-disallowed confirmed country. |
| A shopper edits the cart after confirmation                       | The original attempt retains its confirmed country.                                 |
| A nonstaff user writes settings, or a stale staff tab saves       | The operation rejects the request without changing the policy.                      |
| Codes are duplicated, unknown, or missing for a restricted policy | Validation rejects the request.                                                     |

Core CMS tests and the starter settings screen test provide local evidence.
After building, run `cd packages/starter && node scripts/verify-selling-countries-host.mjs`
for the local PGlite CMS HTTP fixture. It checks staff denial and the missing,
disallowed and allowed checkout paths.

The billing country is shopper-supplied. This does not verify it against a
payment provider's billing address or restrict the shipping destination.
Previously issued hosted payment sessions can remain payable at the provider;
settlement and recovery must continue to reconcile them. Independent host and
released-artifact verification remain open. This slice does not close M07.
