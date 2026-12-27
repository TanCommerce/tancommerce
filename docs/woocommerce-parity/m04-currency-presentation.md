# Store currency presentation

WooCommerce 11.4.1 inherited reference ORD-008 and PRICE-012 cover currency display settings.
TanCommerce exposes an authorized CMS staff setting for symbol position, separators
and minimum decimal places. The formatter preserves the source minor units and
never converts currencies. The existing money contract defaults to two minor-unit
digits. Hosts using other scales must supply the scale to the formatter.

The starter applies the setting to product prices, cart, checkout and shopper
order views. Other surfaces, including staff reports, external email templates
and host integrations, retain their existing formatting. The starter loads the
public preference after hydration, so initial server-rendered prices use the
existing default. Currency selection, exchange and payment precision changes
remain outside this slice.

Local tests cover formatting, access, invalid settings and stale writes.
The built CMS/PGlite host check exercises staff and public operations with
`pnpm --dir packages/starter currency-presentation:verify-host`. A
representative host and released consumer must verify settings propagation
before a broader parity claim.
