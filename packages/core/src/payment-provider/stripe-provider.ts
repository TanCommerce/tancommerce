import { registerPaymentProvider } from "./registry.ts";
import type { PaymentProvider } from "./types.ts";

/**
 * Stripe provider stub — charge / hosted checkout / webhook verify land in
 * the checkout phase. Secrets must come from env (never public CMS fields).
 *
 * Required env (host):
 * - STRIPE_SECRET_KEY
 * - STRIPE_WEBHOOK_SECRET
 * - STRIPE_PUBLISHABLE_KEY (optional; may also live in store settings)
 */
export const stripePaymentProvider: PaymentProvider = {
  id: "stripe",
  label: "Stripe",
  capabilities: {
    hostedCheckout: true,
    onPageCheckout: true,
    refunds: true,
    subscriptions: true,
    connect: true,
    splits: true,
  },
  charge: async () => {
    throw new Error(
      "stripePaymentProvider.charge is not implemented yet (phase: checkout + Stripe).",
    );
  },
  initHostedCheckout: async () => {
    throw new Error(
      "stripePaymentProvider.initHostedCheckout is not implemented yet (phase: checkout + Stripe).",
    );
  },
  refund: async () => {
    throw new Error(
      "stripePaymentProvider.refund is not implemented yet (phase: checkout + Stripe).",
    );
  },
  verifyWebhook: async () => {
    throw new Error(
      "stripePaymentProvider.verifyWebhook is not implemented yet (phase: checkout + Stripe). Use the raw request body for HMAC verify.",
    );
  },
};

export function registerStripeProvider(): void {
  registerPaymentProvider(stripePaymentProvider);
}
