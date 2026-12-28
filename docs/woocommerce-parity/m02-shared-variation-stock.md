# Shared variation stock

The [WooCommerce variable product guide](https://woocommerce.com/document/variable-product/)
describes product-level, variation-level and mixed inventory management. This
comparison targets WooCommerce 11.4.1 and was reviewed 2026-12-28 for CAT-021.

Merchants can enable shared stock on a variable product and select product
stock for individual variations. Other variations can retain independent stock.
Checkout locks the product and variations, accounts for holds across sibling
variations, and allocates each shared unit once. Backorder policy comes from
the product for shared stock. A changed stock owner during a held checkout
blocks settlement for reconciliation.

Restoration uses the stock owner recorded at checkout. Stock reports identify
shared quantities and link to the product editor. Merchant threshold alerts
and shopper restock notifications observe product stock changes.

Local tests cover shared and independent quantities, competing holds,
zero-total completion, settlement and restoration, changed owners, reporting,
and notification delivery. Provider and independent host verification,
WooCommerce migration of parent-managed stock, and released-consumer proof
remain open. A full inventory or milestone parity claim is still pending.
