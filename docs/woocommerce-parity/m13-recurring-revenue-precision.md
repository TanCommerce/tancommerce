# Gross recurring revenue precision

The Stripe report normalizes supported active, licensed, fixed-price subscriptions
into monthly minor units by currency. It uses 365 days or 52 weeks per year
for daily and weekly estimates, 12 months per year for monthly prices, and
the configured interval count. This is a gross estimate before discounts and
taxes. It does not represent collected revenue or prove subscription extension
parity.

The report sums exact fractions and rounds once per currency. Six annual
subscriptions priced at one minor unit each therefore contribute one monthly
minor unit. Totals outside the safe integer range fail explicitly. The focused
Stripe client fixture tests cover normalization, rounding and overflow.
Provider and released artifact verification remain separate.
