# M02 CSV sale end dates

## Reference and scope

[WooCommerce 11.4's developer advisory](https://developer.woocommerce.com/2026/12/01/woocommerce-11-4-pre-release/#csv-imported-sale-end-dates-without-a-time-now-end-at-235959)
describes date-only sale end values lasting through 23:59:59 in the store's
time zone. The comparison target is WooCommerce 11.4.1, checked on 2026-12-23.

TanCommerce's supported simple-product CSV stores calendar dates. The pricing
engine interprets the end date as an exclusive boundary at the beginning of
the following store-local day. Catalog and checkout both derive prices from
that boundary. The store time zone is private merchant configuration and
defaults to UTC when absent.

## Acceptance and limits

| Scenario                                                     | Observable result                                                                                                                                      |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A date-only sale is imported for one store-local day         | The stored start and end remain that calendar date. The regular price applies before the day begins and the sale price applies from its first instant. |
| The last day crosses a daylight-saving transition            | The sale applies through the last instant of the local day and ends at the next local midnight. Catalog and checkout agree.                            |
| An invalid calendar date or a time-bearing value is imported | Validation rejects the row before writes.                                                                                                              |
| A date column is absent from a product update                | The existing value is preserved. An explicitly empty cell clears the corresponding date.                                                               |

The supported CSV subset excludes timestamps, offsets, relative expressions,
and variation rows. WooCommerce also accepts time-bearing and relative values.
This check covers date-only behavior, not full CSV or pricing parity.

The integrated scenario lives in `packages/core/tests/product-csv-sale-window.test.ts`.
It imports through the authorized CMS operation and checks catalog, cart and
checkout prices across the New York fall daylight-saving boundary. Existing
CSV validation and update tests cover invalid inputs and field presence.
Local tests do not establish a released artifact or independently hosted behavior.
