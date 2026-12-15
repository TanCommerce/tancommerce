---
"tancommerce": minor
"@tancommerce/min-max-quantity": minor
---

Redact raw variant fields from generic public CMS reads; use the catalog projection for shopper-visible variant data. Published variant IDs remain visible under the pinned CMS public-read behavior.

Update the quantity-rule extension to resolve public variants safely when raw fields are protected. The core and extension releases must be coordinated for stores using the public quantity-rule operation.
