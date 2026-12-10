# Private Cart Data Model

| Field           | Meaning                                                                  |
| --------------- | ------------------------------------------------------------------------ |
| CMS document ID | Hash of the plugin name and stable identity supplied by the host         |
| `published`     | Always false. The committed document is available to trusted server code |
| `items`         | Array of distinct variant lines, empty after the last line is removed    |
| `_revision`     | CMS revision used for compare-and-set updates                            |

Each line records the variant and parent product IDs, a positive integer quantity, a unit amount
in minor units, and the currency. A nonempty cart has one currency, derived from the first line.
The cart stores no customer email, session token, or raw shopper identity.
