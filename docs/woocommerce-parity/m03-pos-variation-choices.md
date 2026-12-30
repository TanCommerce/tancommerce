# POS variation choices

The [WooCommerce POS guide](https://woocommerce.com/document/woocommerce-pos-configuration-troubleshooting/)
and [variable products guide](https://woocommerce.com/document/variable-product/)
describe supported variable products and variation-specific prices and stock.
The comparison target is WooCommerce 11.4.1, reviewed 2026-12-30.

Authorized staff can call `tancommerceGetPosVariationChoices` with a variant ID.
The operation returns published attribute names and allowed terms for that
variant. Fixed attributes have one term. A wildcard attribute exposes its
assigned terms and sets `requiresSelection`. Simple products have no choices.
Hidden, unpublished, downloadable and unavailable variants are rejected.
Online catalog visibility does not determine POS visibility.

For a wildcard, submit one term per attribute in `attributeTermIds` on the
POS item. The server validates the selection and resolves the current ordered
variation match during quote and cash confirmation. A different winning
variant, ambiguous priority, missing term or invalid selection fails closed.
The current POS input permits one line per variant ID, so different selections
of the same wildcard variant cannot appear together in one sale.

The CMS integration test `packages/core/tests/pos-variation-choices.test.ts`
covers staff authorization, published choices, fixed and wildcard matches,
conflicting precedence, incomplete input and a change before cash completion.
Independent host UI and released-consumer verification remain open.
