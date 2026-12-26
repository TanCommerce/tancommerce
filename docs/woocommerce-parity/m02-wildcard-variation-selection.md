# Explicit wildcard variation selection

The catalog accepts a fixed term or an explicitly configured wildcard for each
assigned product attribute. The lowest variation order wins when multiple
published, active variations match. Equal winning orders are rejected so a
merchant can resolve ambiguous configuration. Missing attributes never become
implicit wildcards. The server validates the selection against public product
attributes and the cart independently resolves price and stock.

The reference is WooCommerce 11.4.1 [VariationMatcher](https://github.com/woocommerce/woocommerce/blob/11.4.1/plugins/woocommerce/src/Internal/ProductVariations/VariationMatcher.php).
WooCommerce uses its child ordering and supports additional visibility filters.
This slice uses explicit numeric order and rejects ties. It does not implement
WooCommerce's ID-based earlier-match warning or its configurable visibility
filters. Cart identity for different choices of the same wildcard variant and
stock-hiding policy remain open. The resolver marks wildcard matches with
`requiresSelection`. Cart writes and checkout revalidation reject these variants
until selected values can be persisted through orders. The starter reports the
unsupported outcome. Full variation parity is unverified.

The focused CMS-backed tests cover fixed and wildcard precedence, all-wildcard
variants, equal-order ambiguity, invalid configurations, draft variants and
incomplete selections. Existing exact-selection tests cover private products
and foreign terms.
