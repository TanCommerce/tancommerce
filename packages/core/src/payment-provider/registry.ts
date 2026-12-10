import type { PaymentProvider, PaymentProviderId } from "./types.ts";

const providers = new Map<PaymentProviderId, PaymentProvider>();

export function registerPaymentProvider(provider: PaymentProvider): void {
  if (!provider.id.trim()) {
    throw new Error("PaymentProvider.id is required");
  }
  providers.set(provider.id, provider);
}

export function getPaymentProvider(id: PaymentProviderId): PaymentProvider | undefined {
  return providers.get(id);
}

export function requirePaymentProvider(id: PaymentProviderId): PaymentProvider {
  const provider = providers.get(id);
  if (!provider) {
    throw new Error(
      `Payment provider "${id}" is not registered. Import the provider package (e.g. tancommerce/payment-provider for Stripe) at server runtime.`,
    );
  }
  return provider;
}

export function listPaymentProviders(): Array<PaymentProvider> {
  return [...providers.values()];
}

/** Test helper — clears the registry. */
export function clearPaymentProviders(): void {
  providers.clear();
}
