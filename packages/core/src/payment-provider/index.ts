export type {
  ChargeInput,
  ChargeResult,
  HostedCheckoutInput,
  HostedCheckoutResult,
  PaymentProvider,
  PaymentProviderCapabilities,
  PaymentProviderId,
  RefundInput,
  RefundResult,
  WebhookEvent,
  WebhookVerifyInput,
} from "./types.ts";

export {
  clearPaymentProviders,
  getPaymentProvider,
  listPaymentProviders,
  registerPaymentProvider,
  requirePaymentProvider,
} from "./registry.ts";

export { mockPaymentProvider } from "./mock-provider.ts";
export { registerStripeProvider, stripePaymentProvider } from "./stripe-provider.ts";

import { registerPaymentProvider } from "./registry.ts";
import { stripePaymentProvider } from "./stripe-provider.ts";

/** Stripe is first-class: importing the payment-provider entry registers it. */
registerPaymentProvider(stripePaymentProvider);
