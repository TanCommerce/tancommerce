import { registerPaymentProvider } from "tancommerce/payment-provider";
import type {
  PaymentProvider,
  PaymentProviderScope,
  ScopedPaymentProvider,
} from "tancommerce/payment-provider";
import { createPaystackWebhookVerifier } from "./webhook.ts";
import type { PaystackWebhookOptions } from "./webhook.ts";
export { createPaystackHostedClient } from "./provider.ts";
export type { PaystackHostedClientOptions, PaystackMarketplacePlan } from "./provider.ts";
export { createPaystackDisputeClient } from "./disputes.ts";
export type { PaystackDisputeClientOptions, PaystackDisputeExpectation } from "./disputes.ts";
export { createPaystackRefundClient } from "./refunds.ts";
export type { PaystackRefundClientOptions, PaystackRefundInput } from "./refunds.ts";
export {
  createPaystackHostedProvider,
  createPaystackMarketplaceRefundAdapter,
} from "./hosted-provider.ts";
export type { PaystackHostedProvider, PaystackHostedProviderOptions } from "./hosted-provider.ts";
export { listPaystackSellerPayoutCountries } from "./payout-countries.ts";
export { verifyPaystackSplitEvent } from "./split-evidence.ts";

/** Only webhook signature verification is implemented. */
export const paystackPaymentProvider: PaymentProvider = {
  id: "paystack",
  label: "Paystack",
  capabilities: {
    hostedCheckout: false,
    onPageCheckout: false,
    refunds: false,
    subscriptions: false,
    connect: false,
    splits: false,
  },
  charge: async () => {
    throw new Error("@tancommerce/paystack charge is not implemented yet");
  },
  verifyWebhook: createPaystackWebhookVerifier({ scheme: "current" }),
};

/** Configure the signature scheme per trusted server-side account. */
export function createPaystackPaymentProvider(
  scope: PaymentProviderScope,
  options: PaystackWebhookOptions,
): ScopedPaymentProvider {
  return {
    ...paystackPaymentProvider,
    scope: { ...scope },
    verifyWebhook: createPaystackWebhookVerifier(options),
  };
}

export function registerPaystackProvider(): void {
  registerPaymentProvider(paystackPaymentProvider);
}

registerPaystackProvider();

export { createPaystackSubscriptionClient } from "./subscriptions.ts";
export type { PaystackSubscriptionBinding } from "./subscriptions.ts";
