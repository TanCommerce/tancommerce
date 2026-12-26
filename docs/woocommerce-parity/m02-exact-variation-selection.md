# Exact variation selection

The core catalog can expose published attribute choices for a variable product
and resolve one unambiguous published variant from one selected value per
attribute. Merchants assign the values to each variant in the CMS collection.
Existing ID-based variant selection continues to work.

The resolver rejects missing, duplicate, foreign, unpublished, malformed and
ambiguous selections. It returns only the variant ID and SKU. Cart writes must
still independently resolve the price, availability and stock on the server.

This slice supports exact matches only. WooCommerce wildcard variations,
ordered precedence, and cart identity for different wildcard selections remain
open. The starter presents exact choices and resolves them again on the server when
the shopper adds them to the cart. No complete variable-product parity is claimed.

Local verification covers published and private products, invalid and duplicate
selections, inactive and draft variants, and server-side cart resolution.
The built starter was also exercised with an isolated store and signed guest
session. Valid selection returned a cart redirect and an unknown value was
rejected.
