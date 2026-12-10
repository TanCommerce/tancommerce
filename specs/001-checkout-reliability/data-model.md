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
items. The checkout attempt will record a separately confirmed payable total.

## Planned persistent checkout records

- **Checkout attempt** stores the owner, confirmed cart revision and version, confirmed lines and
  adjustments, charge currency, payable amount, and Stripe account, reference, and retry key.
- **Stock reservation** stores variant quantities, attempt, expiration, and allocation state.
- **Payment confirmation and order** link the verified Stripe reference to the attempt. Record
  each completed settlement effect so later deliveries can resume remaining work.
- **Seller allocation** stores seller identity and connected account, commission, proceeds,
  allocated adjustments, charge model, and transfer, refund, and reversal references. Keep the
  original allocation available even when seller settings change.
