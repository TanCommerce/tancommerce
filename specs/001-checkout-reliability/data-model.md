# Checkout Data Model

## Private cart

| Field           | Meaning                                                                  |
| --------------- | ------------------------------------------------------------------------ |
| CMS document ID | Hash of the plugin name and stable identity supplied by the host         |
| `published`     | Always false. The committed document is available to trusted server code |
| `items`         | Array of distinct variant lines, empty after the last line is removed    |
| `_revision`     | CMS revision used for compare-and-set updates                            |

Each line records the variant and parent product IDs, a positive integer quantity, a unit amount
in minor units, and the currency. A nonempty cart has one currency, derived from the first line.
The cart stores no customer email, session token, or raw shopper identity.

## Merchandise quote

| Field          | Meaning                                                                                                    |
| -------------- | ---------------------------------------------------------------------------------------------------------- |
| `version`      | Opaque identifier derived from the plugin, shopper identity, cart revision, and current priced lines       |
| `currency`     | Currency shared by all current catalog lines                                                               |
| `items`        | Variant, parent product, quantity, current unit amount, and line subtotal                                  |
| `subtotal`     | Sum of line subtotals in integer minor units                                                               |
| `priceChanges` | Previous cart unit amount and currency alongside the corresponding current values for each changed variant |

The quote is derived on read. The cart snapshot records the amounts shown when adding or updating
items.

## Checkout attempt and stock hold

The `checkout_attempt` CMS document is unpublished. It holds all reserved quantities for a single
confirmation, so the accepted quote and the complete hold commit together.

| Field           | Meaning                                                               |
| --------------- | --------------------------------------------------------------------- |
| CMS document ID | Hash of the cart key and the shopper's confirmation request UUID      |
| `cartKey`       | Derived private cart ID used to find the shopper's active hold        |
| `quote`         | Snapshot of the confirmed merchandise pricing and reserved quantities |
| `variantIds`    | IDs used to find holds that compete for the same variants             |
| `expiresAt`     | Absolute expiry in milliseconds since the Unix epoch                  |

Available stock is the on-hand catalog inventory less quantities in unexpired holds.
Expired holds stop reducing availability and remain available for reconciliation.

## Planned persistent checkout records

- **Checkout attempt** will also record the confirmed adjustments and payable amount, Stripe
  reference, and payment and reservation settlement state.
- **Payment confirmation and order** link the verified Stripe reference to the attempt. Record
  each completed settlement effect so later deliveries can resume remaining work.
- **Seller allocation** stores seller identity and connected account, commission, proceeds,
  allocated adjustments, charge model, and transfer, refund, and reversal references. Keep the
  original allocation available even when seller settings change.
