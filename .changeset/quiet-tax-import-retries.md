---
"tancommerce": minor
---

Add opt-in retry-safe tax-rate CSV imports. Identical CSV text reuses the imported rows and reports unchanged counts. Changed or deleted imported rates cause a conflict. Retry-safe imports require atomic storage and collection locks.
