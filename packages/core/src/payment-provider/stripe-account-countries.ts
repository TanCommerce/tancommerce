import Stripe from "stripe";
import { z } from "zod";

const countryCodes = z.array(
  z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{2}$/),
);

/** Filter Stripe account countries by the host's confirmed platform payout policy. */
export async function listStripeSellerPayoutCountries(input: {
  secretKey: string;
  allowedCountries: ReadonlyArray<string>;
}) {
  const allowed = new Set(countryCodes.parse(input.allowedCountries));
  if (allowed.size === 0) {
    return [];
  }
  const stripe = new Stripe(input.secretKey, {
    httpClient: Stripe.createFetchHttpClient(),
    timeout: 5000,
    maxNetworkRetries: 1,
  });
  const supported = new Set<string>();
  for await (const spec of stripe.countrySpecs.list({ limit: 100 })) {
    if (allowed.has(spec.id)) {
      supported.add(spec.id);
    }
  }
  return [...supported].sort();
}
