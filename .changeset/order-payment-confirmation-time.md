---
"tancommerce": patch
---

Record when an order's payment was first confirmed in TanCommerce across hosted providers, cash POS, and offline receipts. Use the signed Stripe paid event time when available so delayed delivery does not shift a payment into a later reporting window.
