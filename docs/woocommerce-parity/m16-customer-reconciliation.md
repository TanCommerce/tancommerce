# M16 customer mapping reconciliation

The [WooCommerce REST customer reference](https://woocommerce.github.io/woocommerce-rest-api-docs/#customer-properties)
defines the source customer ID and email. The comparison uses the approved
11.4.1 baseline, checked 2026-12-27.

```sh
node scripts/woocommerce-parity/reconcile-customers.mjs snapshot.json mappings.json observations.json
node --test scripts/woocommerce-parity/reconcile-customers.test.mjs
```

The snapshot contains `woocommerceVersion` and `customers` with source `id`
and `email`. The mappings file has `customers` entries with `sourceId` and
`targetId`, using the same mapping format as the order planner. Obtain and
independently review the mapping from an authorized host identity export.
The observations array contains `targetId`, `email`, `emailVerified`,
`observedAt` in UTC ISO format with milliseconds, and an opaque `evidenceRef`.
Use host-verified observations and keep their underlying evidence separately.

The tool compares explicit mappings, email equality and host verification flags.
It lowercases the domain only. It flags duplicate emails, missing mappings and
extra observed targets. Exit 0 means the supplied records match these checks,
1 means differences exist, and 2 means invalid inputs. The output contains IDs
but omits email addresses and evidence references. Protect all input and output
files as private merchant data.

An email match does not establish that two accounts belong to the same person.
The tool cannot authenticate observations, verify source ownership, establish
export completeness, migrate credentials or write accounts. Independent identity
review, host authentication and recovery tests, and the remaining financial and
restore gates are required before cutover.
