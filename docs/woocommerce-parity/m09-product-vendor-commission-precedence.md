# M09 Product Vendors commission precedence increment

## Reference and scope

The WooCommerce core reference for this increment is 11.4.1, released
2026-12-17 at tag commit
`1a45846da638c3de37a684554d5331a704df73e1`. The current WooCommerce Product
Vendors extension listing reports version 2.6.2 and WooCommerce 11.4
compatibility. Official Product Vendors documentation and listing were checked
on 2026-12-23. Product Vendors supports store-wide, vendor-level, and
product-level commissions; product-level rates override vendor and store
rates. Rates can be fixed amounts or percentages.

TanCommerce's existing marketplace callback resolves seller ownership and may
now return an explicit server-derived `productCommissionBps` per variant line.
Core freezes that rate into the private marketplace allocation. Precedence is
product rate, seller override, then store default. `0` is an explicit product
override. Existing `commissionBps` input behavior remains compatible, with
seller policy retaining priority over that legacy per-line value.

## Ownership and boundary

`tancommerce` owns the shared checkout allocation contract and commission
precedence. The host application remains responsible for seller ownership,
product-to-seller assignment, product commission storage, and resolving the
product rate from trusted server data in `marketplace.resolve`. The core does
not infer seller ownership from shopper input or expose commission rates in the
public catalog. This keeps host identity and product ownership rules in the
host while making the financial priority deterministic in shared core logic.

This is one Product Vendors capability. It does not add a vendor product editor,
seller product ownership model, fixed-amount commissions, manual commission
adjustments, payout scheduling, or a commission dashboard.

## Acceptance scenarios

| Scenario                                                                   | Observable completion criterion                                                                                           |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| A host resolves a product rate of 12.5% and the seller has a 30% override  | The saved allocation uses 12.5% for that product line.                                                                    |
| A host resolves a product rate of 0% and the seller has a nonzero override | The saved allocation preserves the explicit zero.                                                                         |
| No product rate exists and a seller override exists                        | The saved allocation uses the seller override.                                                                            |
| Neither product nor seller override exists                                 | The allocation uses the store default.                                                                                    |
| A line contains an out-of-range or non-integer product rate                | Checkout fails closed before an allocation is accepted.                                                                   |
| A shopper submits a commission rate in the quote request                   | The strict operation input rejects it; the server callback remains the only source.                                       |
| A quote is confirmed after a server callback resolves the product rate     | The private checkout allocation records the effective rate and seller amount used by later payment and refund operations. |

The governance precedence scenarios are covered in
`packages/core/tests/marketplace-governance.test.ts`. The registered CMS
operation scenario and client-input rejection are covered in
`packages/core/tests/marketplace-host.test.ts`. Allocation snapshot behavior is
covered in `packages/core/tests/marketplace-checkout.test.ts`.

## Evidence state

| Stage                  | State                                          | Evidence                                                                                                                                                                                                                                                                                                                                                      |
| ---------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Specified              | Complete for this increment and its exclusions | This document and the official Product Vendors guide/listing below.                                                                                                                                                                                                                                                                                           |
| Implemented            | Local worktree only                            | The optional product-level basis-point rate is accepted by the trusted resolver, validated, prioritized over seller policy, and frozen in the allocation.                                                                                                                                                                                                     |
| Locally verified       | Passed on the current worktree head            | `vp test` passed all 16 governance, checkout, and registered host-operation tests with no type errors; `vp check` passed all 597 checked files; core and starter builds passed; publint passed for all five publishable packages; declaration scan passed for 17 files across five dist directories; all 73 Markdown files passed relative-link verification. |
| Provider/host verified | Not established                                | No external provider account or independently deployed host was exercised for this increment.                                                                                                                                                                                                                                                                 |
| Merged                 | Not merged                                     | No TanCommerce PR has been opened.                                                                                                                                                                                                                                                                                                                            |
| Released               | Not released                                   | No package artifact containing this change exists.                                                                                                                                                                                                                                                                                                            |

## References

- [WooCommerce Product Vendors guide](https://woocommerce.com/document/product-vendors/)
- [WooCommerce Managing Product Vendors guide](https://woocommerce.com/document/productvendors-faq/)
- [WooCommerce Product Vendors extension listing](https://woocommerce.com/products/product-vendors/)
- [WooCommerce 11.4.1 release](https://github.com/woocommerce/woocommerce/releases/tag/11.4.1)
