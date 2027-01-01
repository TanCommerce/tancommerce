# WooCommerce 11.4.2 checkout-delta evidence audit

**Observed:** 2027-01-01  
**TanCommerce source:** `origin/main` at `1af6095f1ae8683df8b40555642c7789b023656d`  
**WooCommerce source:** 11.4.2 at `be97282db145812d98dc439275117fd295b496bc`

## Local test result

Command run from the TanCommerce worktree:

```sh
vp test packages/core/tests/checkout-payment.test.ts packages/core/tests/offline-payment-checkout.test.ts packages/core/tests/checkout-cancellation.test.ts packages/starter/tests/checkout-destination-screen.test.ts packages/starter/tests/offline-payment-screen.test.ts
```

Vitest reported **5 files passed, 105 tests passed and 3 skipped**. The test run
lasted 82.29 seconds. This is local evidence for the listed TanCommerce test
files. It is not a provider-backed, representative-host, released-package, or
WooCommerce runtime comparison.

The existing tests cover checkout retry and duplicate delivery, provider
session identity, unpaid holds after definitive payment failure, pending
payment reservations, offline unpaid `on-hold` orders, cancellation safety, and
local-pickup selection and presentation. These behaviors are bounded by the
named test files above.

## Required gaps

- **Paying an existing unpaid order.** Inspection of the current core and
  starter sources found no customer route or operation equivalent to
  WooCommerce's order-payment page. Existing checkout attempts begin before
  the payable order exists. Offline payment creates an unpaid order but does
  not establish a customer online-payment route. The 11.4.2 source
  `plugins/woocommerce/templates/checkout/form-pay.php` therefore maps to new
  required candidate capability `PAY-21`. Its acceptance must cover current
  server-derived totals, owner authorization, cancelled/expired/already-paid
  orders, changed totals, retries, and duplicate-charge prevention.
- **Order-save failure before provider start.** The five suites above do not
  contain a focused fault-injection case proving that a failed order or
  reservation persistence step prevents any provider payment attempt.
- **Coupon use on unpaid-order edits.** This test command does not exercise an
  equivalent TanCommerce edit flow or prove coupon usage/release behavior for
  an unpaid order edit. The source-to-row candidate remains open for separate
  contract review.
- **External evidence.** No representative-host or released-artifact check
  was performed by this run. Existing provider sandbox observations do not
  substitute for checkout settlement or order-payment route verification.

The 11.4.2 candidate matrix keeps these gaps open. The passing local tests do
not close D1142-01 or establish a WooCommerce core parity claim.
