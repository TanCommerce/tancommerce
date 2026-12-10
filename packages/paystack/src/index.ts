import { registerPaymentProvider } from "tancommerce/payment-provider";
import type { PaymentProvider } from "tancommerce/payment-provider";

/**
 * Paystack provider stub — implement hosted checkout, webhooks, refunds in
 * the gateway packages phase.
 */
export const paystackPaymentProvider: PaymentProvider = {
  id: "paystack",
  label: "Paystack",
  capabilities: {
    hostedCheckout: true,
    onPageCheckout: true,
    refunds: true,
    subscriptions: false,
    connect: false,
    splits: false,
  },
  charge: async () => {
    throw new Error("@tancommerce/paystack charge is not implemented yet");
  },
  verifyWebhook: async () => {
    throw new Error("@tancommerce/paystack verifyWebhook is not implemented yet");
  },
};

export function registerPaystackProvider(): void {
  registerPaymentProvider(paystackPaymentProvider);
}

registerPaystackProvider();
