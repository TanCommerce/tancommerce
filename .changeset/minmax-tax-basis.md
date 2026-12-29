---
"@tancommerce/starter": patch
"tancommerce": patch
"@tancommerce/min-max-quantity": patch
---

Pass checkout destinations to validation extensions and require server-resolved
tax-inclusive merchandise values for Min/Max order-value limits. Hosts using
value limits must configure the new resolver.
