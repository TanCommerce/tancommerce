# Tax-rate administration and checkout lookup

TAX-06 and TAX-09 are overview rows in the WooCommerce 11.4.1 comparison.
Their detailed children remain the units of the core claim. The
[WooCommerce tax settings guide](https://woocommerce.com/document/setting-up-taxes-in-woocommerce/)
and the tagged [tax matcher](https://github.com/woocommerce/woocommerce/blob/11.3.2/plugins/woocommerce/includes/class-wc-tax.php#L238)
describe the reference. The inherited source links and 11.4.1 delta are
recorded in the [evidence index](./core-11-4-1-evidence-index.md).

TanCommerce defines the rate collection and matching and calculation rules.
The CMS provides collection authorization and document storage. The starter
provides the staff tax-rate screen and CSV controls. The host supplies the
tax jurisdiction policy and trusted destination.

| Scenario                                                                                                           | Local evidence                                                        |
| ------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------- |
| Staff preview and import a valid rate, then export the same fields                                                 | `tax-rate-csv-ops.test.ts`, `tax-rates-screen.test.ts`                |
| Anonymous, owner and viewer callers cannot import                                                                  | `tax-rate-csv-ops.test.ts`                                            |
| Invalid rows and unsupported transaction modes make no writes                                                      | `tax-rate-csv-ops.test.ts`                                            |
| A published California rate matches the configured postcode and city and produces 825 minor units of tax on 10,000 | CMS import through checkout calculation in `tax-rate-csv-ops.test.ts` |
| A different region or postcode has no matching rate and produces no tax                                            | `tax-rate-csv-ops.test.ts`, `tax-rates.test.ts`                       |
| Draft rates do not participate in lookup                                                                           | `tax-rate-loading.test.ts`                                            |

These scenarios establish bounded local behavior. Host address selection,
production storage and released-consumer verification remain open.
The host must configure applicable rates. An unmatched destination does not
establish that no tax is legally owed. The CSV import creates records and
does not deduplicate existing rates.
