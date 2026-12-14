import { z } from "zod";
import type {
  PaymentProvider,
  PaymentProviderCapabilities,
  PaymentProviderId,
  PaymentProviderScope,
  ScopedPaymentProvider,
  CheckoutRequirements,
} from "./types.ts";

const scopeSchema = z.strictObject({
  marketplace: z
    .string()
    .min(1)
    .refine((value) => value === value.trim()),
  account: z
    .string()
    .min(1)
    .refine((value) => value === value.trim()),
  environment: z.enum(["test", "live"]),
});
const featureSchema = z.enum([
  "customer_details",
  "billing_address",
  "shipping_address",
  "promotions",
  "shipping",
  "inclusive_tax",
  "exclusive_tax",
  "recurring",
  "trial",
]);
const routingSchema = z.strictObject({
  timing: z.enum(["payment", "fulfillment"]),
  feeBearer: z.enum(["platform", "seller", "customer"]),
});
const checkoutRequirementsSchema = z.strictObject({
  style: z.enum(["hosted", "on_page"]),
  currency: z.string().regex(/^[A-Z]{3}$/),
  paymentMethods: z.array(z.string().regex(/^[a-z][a-z0-9_]{0,63}$/)).max(32),
  features: z.array(featureSchema).max(32),
  marketplace: routingSchema.optional(),
});
const checkoutSupportSchema = z.strictObject({
  currencies: z.array(z.string().regex(/^[A-Z]{3}$/)),
  paymentMethods: z.array(z.string().regex(/^[a-z][a-z0-9_]{0,63}$/)),
  features: z.array(featureSchema),
  marketplace: z.array(routingSchema).optional(),
});

export function validatePaymentProviderScope(scope: PaymentProviderScope): PaymentProviderScope {
  const parsed = scopeSchema.safeParse(scope);
  if (!parsed.success) {
    throw new Error("Invalid payment provider scope");
  }
  return parsed.data;
}

function scopeKey(scope: PaymentProviderScope) {
  const parsed = validatePaymentProviderScope(scope);
  return JSON.stringify([parsed.marketplace, parsed.account, parsed.environment]);
}

function validateProvider(provider: PaymentProvider): void {
  if (!provider.id.trim()) {
    throw new Error("PaymentProvider.id is required");
  }
  if (provider.capabilities.hostedCheckout && !provider.initHostedCheckout) {
    throw new Error(
      `Payment provider "${provider.id}" declares hostedCheckout without an implementation`,
    );
  }
  if (provider.capabilities.refunds && !provider.refund) {
    throw new Error(`Payment provider "${provider.id}" declares refunds without an implementation`);
  }
  if (provider.capabilities.onPageCheckout && !provider.charge) {
    throw new Error(
      `Payment provider "${provider.id}" declares onPageCheckout without an implementation`,
    );
  }
  if (provider.capabilities.splits && !provider.initHostedMarketplaceCheckout) {
    throw new Error(
      `Payment provider "${provider.id}" declares splits without a supported contract`,
    );
  }
  for (const feature of ["connect", "subscriptions"] as const) {
    if (provider.capabilities[feature]) {
      throw new Error(
        `Payment provider "${provider.id}" declares ${feature} without a supported contract`,
      );
    }
  }
}

/** Create an independent registry for a host's server-side provider instances. */
export function createPaymentProviderRegistry() {
  const providers = new Map<PaymentProviderId, PaymentProvider>();

  function registerPaymentProvider(provider: PaymentProvider): void {
    validateProvider(provider);
    const existing = providers.get(provider.id);
    if (existing && existing !== provider) {
      throw new Error(`Payment provider "${provider.id}" is already registered`);
    }
    providers.set(provider.id, provider);
  }

  function getPaymentProvider(id: PaymentProviderId): PaymentProvider | undefined {
    return providers.has(id) ? requirePaymentProvider(id) : undefined;
  }

  function requirePaymentProvider(id: PaymentProviderId): PaymentProvider {
    const provider = providers.get(id);
    if (!provider) {
      throw new Error(
        `Payment provider "${id}" is not registered. Import the provider package (e.g. tancommerce/payment-provider for Stripe) at server runtime.`,
      );
    }
    if (provider.id !== id) {
      throw new Error(`Payment provider identity changed after registration for "${id}"`);
    }
    validateProvider(provider);
    return provider;
  }

  /** Fail before initiating payment when a requested feature is unavailable. */
  function requirePaymentProviderCapabilities(
    id: PaymentProviderId,
    required: ReadonlyArray<keyof PaymentProviderCapabilities>,
  ): PaymentProvider {
    const provider = requirePaymentProvider(id);
    const missing = required.filter((feature) => provider.capabilities[feature] !== true);
    if (missing.length > 0) {
      throw new Error(`Payment provider "${id}" does not support: ${missing.join(", ")}`);
    }
    return provider;
  }

  function listPaymentProviders(): Array<PaymentProvider> {
    return [...providers.keys()].map((id) => requirePaymentProvider(id));
  }

  /** Test helper — clears the registry. */
  function clearPaymentProviders(): void {
    providers.clear();
  }
  return {
    register: registerPaymentProvider,
    get: getPaymentProvider,
    require: requirePaymentProvider,
    requireCapabilities: requirePaymentProviderCapabilities,
    list: listPaymentProviders,
    clear: clearPaymentProviders,
  };
}

function assertBoundScope(
  key: string,
  provider: PaymentProvider,
): asserts provider is ScopedPaymentProvider {
  if (!provider.scope || scopeKey(provider.scope) !== key) {
    throw new Error(`Payment provider "${provider.id}" does not match the requested scope`);
  }
}

/** Verify all requested features against the selected provider instance. */
export function assertCheckoutRequirements(
  provider: PaymentProvider,
  requirements: CheckoutRequirements,
) {
  const id = provider.id;
  validateProvider(provider);
  const request = checkoutRequirementsSchema.safeParse(requirements);
  const support = checkoutSupportSchema.safeParse(provider.checkoutSupport);
  if (!request.success) {
    throw new Error("Invalid checkout requirements");
  }
  if (!support.success) {
    throw new Error(`Payment provider "${id}" has no verified checkout support for this account`);
  }
  const needed = request.data.style === "hosted" ? "hostedCheckout" : "onPageCheckout";
  if (provider.capabilities[needed] !== true) {
    throw new Error(`Payment provider "${id}" does not support ${needed}`);
  }
  if (!support.data.currencies.includes(request.data.currency)) {
    throw new Error(`Payment provider "${id}" does not support currency ${request.data.currency}`);
  }
  const missingMethods = request.data.paymentMethods.filter(
    (method) => !support.data.paymentMethods.includes(method),
  );
  if (missingMethods.length) {
    throw new Error(
      `Payment provider "${id}" does not support payment methods: ${missingMethods.join(", ")}`,
    );
  }
  const missingFeatures = request.data.features.filter(
    (feature) => !support.data.features.includes(feature),
  );
  if (missingFeatures.length) {
    throw new Error(
      `Payment provider "${id}" does not support checkout features: ${missingFeatures.join(", ")}`,
    );
  }
  if (request.data.features.includes("trial") && !request.data.features.includes("recurring")) {
    throw new Error("Trial checkout requires recurring checkout");
  }
  if (request.data.features.includes("recurring") && provider.capabilities.subscriptions !== true) {
    throw new Error(`Payment provider "${id}" does not support subscriptions`);
  }
  if (
    request.data.marketplace &&
    ((request.data.marketplace.timing === "payment" &&
      provider.capabilities.splits !== true &&
      provider.capabilities.connect !== true) ||
      (request.data.marketplace.timing === "fulfillment" &&
        provider.capabilities.sellerTransfers !== true) ||
      !support.data.marketplace?.some(
        (candidate) =>
          candidate.timing === request.data.marketplace?.timing &&
          candidate.feeBearer === request.data.marketplace?.feeBearer,
      ))
  ) {
    throw new Error(
      `Payment provider "${id}" does not support the requested marketplace routing or fee bearer`,
    );
  }
  return request.data;
}

/** Isolates server-configured provider instances by marketplace, account and mode. */
export function createScopedPaymentProviderRegistry() {
  const scopes = new Map<string, ReturnType<typeof createPaymentProviderRegistry>>();

  return {
    register(scope: PaymentProviderScope, provider: ScopedPaymentProvider) {
      const key = scopeKey(scope);
      assertBoundScope(key, provider);
      const registry = scopes.get(key) ?? createPaymentProviderRegistry();
      registry.register(provider);
      scopes.set(key, registry);
    },
    require(scope: PaymentProviderScope, id: PaymentProviderId) {
      const key = scopeKey(scope);
      const registry = scopes.get(key);
      if (!registry) {
        throw new Error(`Payment provider "${id}" is not configured for this scope`);
      }
      const provider = registry.require(id);
      assertBoundScope(key, provider);
      return provider;
    },
    requireCapabilities(
      scope: PaymentProviderScope,
      id: PaymentProviderId,
      required: ReadonlyArray<keyof PaymentProviderCapabilities>,
    ) {
      const key = scopeKey(scope);
      const registry = scopes.get(key);
      if (!registry) {
        throw new Error(`Payment provider "${id}" is not configured for this scope`);
      }
      const provider = registry.requireCapabilities(id, required);
      assertBoundScope(key, provider);
      return provider;
    },
    requireCheckout(
      scope: PaymentProviderScope,
      id: PaymentProviderId,
      requirements: CheckoutRequirements,
    ) {
      const key = scopeKey(scope);
      const registry = scopes.get(key);
      if (!registry) {
        throw new Error(`Payment provider "${id}" is not configured for this scope`);
      }
      const provider = registry.require(id);
      assertBoundScope(key, provider);
      assertCheckoutRequirements(provider, requirements);
      return provider;
    },
  };
}

const defaultRegistry = createPaymentProviderRegistry();
export const registerPaymentProvider = defaultRegistry.register;
export const getPaymentProvider = defaultRegistry.get;
export const requirePaymentProvider = defaultRegistry.require;
export const requirePaymentProviderCapabilities = defaultRegistry.requireCapabilities;
export const listPaymentProviders = defaultRegistry.list;
export const clearPaymentProviders = defaultRegistry.clear;
