import { registerPaymentProvider } from "tancommerce/payment-provider";
import type {
  PaymentProvider,
  PaymentProviderScope,
  ScopedPaymentProvider,
} from "tancommerce/payment-provider";
import { verifyFlutterwaveWebhook } from "./webhook.ts";
export { createFlutterwaveTokenSource } from "./oauth.ts";
export type { FlutterwaveTokenSourceOptions } from "./oauth.ts";
export { createFlutterwaveRefundClient } from "./refunds.ts";
export type { FlutterwaveRefundInput, FlutterwaveRefundWindow } from "./refunds.ts";
export { createFlutterwaveTransferClient } from "./transfers.ts";
export { flutterwaveSandboxTransferScenarioKeys } from "./transfers.ts";
export type { FlutterwaveTransferInput, FlutterwaveTransferWindow } from "./transfers.ts";
export type { FlutterwaveSandboxTransferScenarioKey } from "./transfers.ts";
export { createFlutterwaveChargeClient } from "./charges.ts";
export type { FlutterwaveChargeExpectation } from "./charges.ts";
export { createFlutterwavePaymentVerifier } from "./payment-verifier.ts";
export type { FlutterwavePaymentVerifierOptions } from "./payment-verifier.ts";
export { createFlutterwaveOrderClient } from "./orders.ts";
export type { FlutterwaveOrderClientOptions, FlutterwaveOrderPreparation } from "./orders.ts";
export {
  createFlutterwaveHostedProvider,
  createFlutterwaveMarketplaceTransferAdapter,
  createFlutterwaveMarketplaceRefundAdapter,
} from "./hosted-provider.ts";
export type {
  FlutterwaveHostedProvider,
  FlutterwaveHostedProviderOptions,
} from "./hosted-provider.ts";

/** Safe registration default. Use the explicitly configured v4 factories to enable supported flows. */
export const flutterwavePaymentProvider: PaymentProvider = {
  id: "flutterwave",
  label: "Flutterwave",
  capabilities: {
    hostedCheckout: false,
    onPageCheckout: false,
    refunds: false,
    subscriptions: false,
    connect: false,
    splits: false,
  },
  charge: async () => {
    throw new Error("@tancommerce/flutterwave default provider does not support on-page charges");
  },
  verifyWebhook: verifyFlutterwaveWebhook,
};

/** Bind a provider instance to trusted server-side marketplace configuration. */
export function createFlutterwavePaymentProvider(
  scope: PaymentProviderScope,
): ScopedPaymentProvider {
  return { ...flutterwavePaymentProvider, scope: { ...scope } };
}

export function registerFlutterwaveProvider(): void {
  registerPaymentProvider(flutterwavePaymentProvider);
}

registerFlutterwaveProvider();

export { createFlutterwaveV3PlanSubscriptionClient } from "./payment-plan-subscriptions.ts";
export type { FlutterwavePlanSubscriptionBinding } from "./payment-plan-subscriptions.ts";
