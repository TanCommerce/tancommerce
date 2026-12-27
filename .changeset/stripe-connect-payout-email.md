---
"tancommerce": minor
"@tancommerce/starter": patch
---

Allow marketplaces to email the verified seller when Stripe marks a connected-account payout paid. Queue the notice with the payout update and use a stable delivery key for mail adapters that support idempotency.
