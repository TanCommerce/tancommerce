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
filters. The cart now saves validated attribute term IDs for wildcard variants and
rechecks them against the published product during checkout. A cart permits one
selection per variant. Adding a different selection for that variant returns a
conflict, so separate lines for different choices remain unsupported. The
starter displays the selected terms in checkout. Full variation parity is
unverified.

The focused CMS-backed tests cover fixed and wildcard precedence, all-wildcard
variants, equal-order ambiguity, invalid configurations, draft variants and
incomplete selections. Existing exact-selection tests cover private products
and foreign terms.

The CMS-backed test also covers cart persistence, conflicting selections,
unpublished terms, quote recalculation and a zero-total order snapshot.
Paid-provider order presentation and multiple lines for the same wildcard
variant still require separate verification.

After building, `cd packages/starter && pnpm wildcard:verify-host` exercises
the built package through the CMS HTTP handler on an isolated local PGlite
host. It verifies the conflicting-selection rejection, quote and zero-total
order snapshot. Independent host and paid-provider verification remain open.
