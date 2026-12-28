# Default variation choices

The [WooCommerce variable product guide](https://woocommerce.com/document/variable-product/)
describes default form values. This comparison targets WooCommerce 11.4.1,
reviewed 2026-12-28, under CAT-005 and M02.

Staff can select assigned attribute values as defaults in the CMS product
editor. The catalog exposes only defaults that still belong to published
choices, with at most one value per attribute. Invalid or stale defaults are
ignored. The starter preselects valid values and resolves a complete selection
using the existing variation resolver. Checkout still validates the selection,
price and stock on the server. A partial default leaves other choices open.

The variable catalog migration maps source defaults through the reviewed
attribute bindings. Unknown values, duplicate attributes and conflicting
retries are rejected. Reconciliation compares the stored defaults as well.

Local evidence covers CMS staff and public access, stale values, partial
selection, import validation and retry, and starter selection changes.
Browser and independent host verification, released-consumer evidence and
the remaining M02 gates are still open.
