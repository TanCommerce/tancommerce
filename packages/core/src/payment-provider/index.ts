export type {
  ChargeInput,
  ChargeResult,
  CheckoutFeature,
  CheckoutRequirements,
  CheckoutSupport,
  MarketplaceRoutingRequirement,
  HostedCheckoutInput,
  HostedMarketplacePlan,
  HostedCheckoutAttemptOutcome,
  HostedCheckoutResult,
  PaymentProvider,
  PaymentProviderCapabilities,
  PaymentProviderId,
  PaymentProviderScope,
  RefundInput,
  RefundResult,
  ScopedPaymentProvider,
  WebhookEvent,
  WebhookVerifyInput,
} from "./types.ts";

export {
  clearPaymentProviders,
  createPaymentProviderRegistry,
  createScopedPaymentProviderRegistry,
  getPaymentProvider,
  listPaymentProviders,
  registerPaymentProvider,
  requirePaymentProvider,
  requirePaymentProviderCapabilities,
} from "./registry.ts";

export { submitHostedCheckoutOnce } from "./hosted-attempt.ts";
export { createStripeOnboardingLinkOnce } from "./stripe-onboarding-link.ts";
export type { StripeOnboardingLinkInput } from "./stripe-onboarding-link.ts";
export { inspectStripeRecipient } from "./stripe-recipient.ts";
export {
  createStripeRecipientForOnboardingOnce,
  verifyStripeRecipientOnboardingEvidence,
} from "./stripe-recipient-onboarding.ts";
export type {
  StripeRecipientOnboardingEvidenceInput,
  StripeRecipientOnboardingInput,
} from "./stripe-recipient-onboarding.ts";
export { findStripeTransfer, inspectStripeTransfer } from "./stripe-transfer.ts";
export { listStripeSellerPayoutCountries } from "./stripe-account-countries.ts";
export { listStripeConnectedPayouts } from "./stripe-payout.ts";

export { mockPaymentProvider } from "./mock-provider.ts";
export {
  createStripePaymentProvider,
  registerStripeProvider,
  stripePaymentProvider,
} from "./stripe-provider.ts";

import { registerPaymentProvider } from "./registry.ts";
import { stripePaymentProvider } from "./stripe-provider.ts";

/** Stripe is first-class: importing the payment-provider entry registers it. */
registerPaymentProvider(stripePaymentProvider);

export { calculateStripeTax } from "./stripe-tax-calculation.ts";
export type {
  StripeTaxCalculationInput,
  StripeTaxCalculationResult,
} from "./stripe-tax-calculation.ts";

export { recordStripeTaxTransaction } from "./stripe-tax-transaction.ts";
export type {
  StripeTaxTransactionInput,
  StripeTaxTransactionResult,
} from "./stripe-tax-transaction.ts";

export { reverseStripeTaxTransaction } from "./stripe-tax-reversal.ts";
export type { StripeTaxReversalInput, StripeTaxReversalResult } from "./stripe-tax-reversal.ts";
