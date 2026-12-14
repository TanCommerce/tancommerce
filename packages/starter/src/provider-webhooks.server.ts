import { handleProviderPaymentWebhook } from "tancommerce";
import type { ProviderPaymentWebhookOptions } from "tancommerce";

export type StarterProviderId = "paystack" | "flutterwave";
export type StarterProviderWebhooks = Partial<
  Record<StarterProviderId, ProviderPaymentWebhookOptions>
>;

let configured = new Map<StarterProviderId, ProviderPaymentWebhookOptions>();

/** Install immutable, server-only provider webhook configuration during CMS startup. */
export function configureProviderWebhooks(options?: StarterProviderWebhooks) {
  const next = new Map<StarterProviderId, ProviderPaymentWebhookOptions>();
  for (const providerId of ["paystack", "flutterwave"] as const) {
    const config = options?.[providerId];
    if (!config) {
      continue;
    }
    if (config.providerId !== providerId) {
      throw new Error("Provider webhook route and configured provider do not match.");
    }
    next.set(providerId, config);
  }
  configured = next;
}

export function handleStarterProviderWebhook(request: Request, providerId: StarterProviderId) {
  const options = configured.get(providerId);
  return options
    ? handleProviderPaymentWebhook(request, options)
    : Promise.resolve(new Response(null, { status: 503 }));
}
