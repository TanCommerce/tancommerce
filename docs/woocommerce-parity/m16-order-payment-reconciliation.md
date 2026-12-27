# M16 order payment reconciliation

The [WooCommerce REST order reference](https://woocommerce.github.io/woocommerce-rest-api-docs/#order-properties) exposes order status, payment method, transaction ID and payment dates. It was reviewed on 2026-12-26 for the 11.4.1 baseline. These fields alone do not establish a successful provider capture.

The bounded reconciliation tool compares the existing [order plan](./m16-order-mapping.md) and [order reconciliation](./m16-order-reconciliation.md) inputs with independently collected payment observations.

```sh
node scripts/woocommerce-parity/reconcile-order-payments.mjs plan.json mappings.json targets.json observations.json
```

The observations file is an array. Each entry supplies `sourceOrderId`, `status` (`unpaid`, `authorized`, `paid`, `failed` or `no_payment_required`), `kind` (`provider`, `manual_offline` or `no_payment`), an opaque `reference`, a UTC ISO `observedAt`, `currency` and integer `capturedAmount`. Collect and independently review these observations from authorized provider or offline records. Never include credentials or payment instrument data. A zero-total observation uses `no_payment` and `no_payment_required`. A paid observation must cover the full positive order total. Partial captures and refunds are outside this bounded tool.

Exit 0 means the supplied records match the checked order and payment fields. Exit 1 reports differences or missing observations. Exit 2 rejects invalid or duplicate inputs. The output omits observation references. The tool cannot authenticate the supplied evidence or establish that all source and target orders were exported. It never authorizes cutover.

Host identity, tax, shipping, fees, fulfillment, inventory, refunds, provider verification and restore rehearsals remain separate gates. Protect all inputs and outputs as private merchant data.
