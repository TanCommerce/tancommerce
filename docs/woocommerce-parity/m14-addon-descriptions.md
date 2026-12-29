# M14 Product Add-Ons descriptions

The [official Product Add-Ons guide](https://woocommerce.com/document/product-add-ons/)
reviewed on 2026-12-29 allows HTML in descriptions. The selected extension's
licensed artifact and independent inventory approval remain outstanding.

Merchant descriptions can contain a bounded subset of HTML formatting.
The extension parses descriptions on the server and projects a tree of text,
paragraphs, line breaks, emphasis, lists, code and links. It discards active
content and foreign namespaces, strips attributes and permits only HTTP(S) or
local absolute-path links. Older clients receive plain text. The starter renders
the tree with React elements and checks link schemes again.

The [parser tests](../../packages/product-add-ons/tests/description.test.ts),
[CMS integration test](../../packages/core/tests/product-add-ons.test.ts) and
[starter tests](../../packages/starter/tests/product-add-ons.test.tsx) cover
safe formatting, unsafe links, scripts, public projection and rendering.
Unsupported HTML is omitted or unwrapped. This does not support arbitrary
HTML, styling, uploads or a complete WooCommerce reference comparison.
