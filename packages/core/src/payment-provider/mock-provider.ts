import type { PaymentProvider } from "./types.ts";

/** Deterministic provider for unit tests (tok_decline declines). */
export const mockPaymentProvider: PaymentProvider = {
  id: "mock",
  label: "Mock",
  capabilities: {
    hostedCheckout: false,
    onPageCheckout: true,
    refunds: true,
    subscriptions: false,
    connect: false,
    splits: false,
  },
  charge: async ({ paymentToken }) => {
    if (paymentToken === "tok_decline") {
      return { transactionId: "tx_failed", status: "declined" };
    }
    return { transactionId: `tx_${paymentToken}`, status: "succeeded" };
  },
  refund: async ({ transactionId, idempotencyKey }) => ({
    refundId: `re_${transactionId}_${idempotencyKey}`,
    status: "succeeded",
  }),
  verifyWebhook: async () => null,
};
