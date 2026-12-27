# Pricing, coupon, tax and shipping local evidence

The [11.4.1 evidence index](./core-11-4-1-evidence-index.md) links these
bounded scenarios to inherited WooCommerce 11.3.2 rows. The reference-specific
worked examples and tests remain subject to independent review for 11.4.1.

| Rows                      | Local scenarios and evidence                                                                                                                                                                                                |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CPN-01–03                 | `coupon-checkout.test.ts` covers percentage and fixed discounts, allocation and rounding.                                                                                                                                   |
| CPN-04–06                 | The same suite covers expiry, invalid codes, concurrent usage holds, shopper limits and spend thresholds.                                                                                                                   |
| CPN-07–09                 | The same suite and `coupon-email.test.ts` cover product, variation, category, sale and billing-email restrictions.                                                                                                          |
| CPN-10, CPN-12–16         | The same suite covers ordering, free-shipping eligibility, individual-use, item limits, brand restrictions and enablement.                                                                                                  |
| TAX-01–04, TAX-10, TAX-17 | `tax-checkout.test.ts`, `tax.test.ts` and `store-checkout-tax-policy.test.ts` cover inclusive and exclusive prices, location, shipping class, rounding and trusted exemptions.                                              |
| TAX-11–14                 | `tax-rates.test.ts` covers priority, geography, city, wildcard and range matching, and malformed records.                                                                                                                   |
| SHIP-11–12, SHIP-14–17    | `coupon-checkout.test.ts`, `shipping-methods.test.ts`, `shipping-free.test.ts`, `shipping-class-cost.test.ts` and `shipping-zones.test.ts` cover selected rates, configured costs, pickup, free shipping and zone matching. |

Test files are under `packages/core/tests`. Run them from the core package
with `vp test --maxWorkers=2` and the filenames above. The tests exercise
local supported configurations. Host transport, released artifacts, provider
rates and unsupported configuration cases require separate evidence.
