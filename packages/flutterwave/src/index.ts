import { registerPaymentProvider } from "tancommerce/payment-provider";
import type { PaymentProvider } from "tancommerce/payment-provider";

/**
 * Flutterwave provider stub — implement hosted checkout, webhooks, refunds in
 * the gateway packages phase.
 */
export const flutterwavePaymentProvider: PaymentProvider = {
  id: "flutterwave",
  label: "Flutterwave",
  capabilities: {
    hostedCheckout: true,
    onPageCheckout: true,
    refunds: true,
    subscriptions: false,
    connect: false,
    splits: false,
  },
  charge: async () => {
    throw new Error("@tancommerce/flutterwave charge is not implemented yet");
  },
  verifyWebhook: async () => {
    throw new Error("@tancommerce/flutterwave verifyWebhook is not implemented yet");
  },
};

export function registerFlutterwaveProvider(): void {
  registerPaymentProvider(flutterwavePaymentProvider);
}

registerFlutterwaveProvider();
