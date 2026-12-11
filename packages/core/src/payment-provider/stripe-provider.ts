import Stripe from "stripe";
import { CmsError } from "@tanstack/cms-core";
import { registerPaymentProvider } from "./registry.ts";
import type { HostedCheckoutInput, PaymentProvider, WebhookVerifyInput } from "./types.ts";

type StripeCheckoutInput = Omit<HostedCheckoutInput, "customerEmail"> & {
  customerEmail?: string;
};

export async function verifyStripeEvent({ rawBody, signatureHeader, secret }: WebhookVerifyInput) {
  if (!signatureHeader || !secret) {
    return null;
  }
  const payload =
    typeof rawBody === "string" || ArrayBuffer.isView(rawBody) ? rawBody : new Uint8Array(rawBody);
  try {
    return await Stripe.webhooks.constructEventAsync(payload, signatureHeader, secret);
  } catch {
    return null;
  }
}

export function createStripeCheckoutClient() {
  const key = process.env.STRIPE_SECRET_KEY?.trim();
  const mode = key && /^(?:sk|rk)_(test|live)_/.exec(key)?.[1];
  if (!key || !mode) {
    throw new CmsError("Stripe checkout is not configured.", "NOT_CONFIGURED");
  }
  const stripe = new Stripe(key, {
    httpClient: Stripe.createFetchHttpClient(),
    maxNetworkRetries: 2,
    timeout: 10_000,
  });
  return {
    livemode: mode === "live",
    async accountId() {
      const account = await stripe.accounts.retrieveCurrent();
      return account.id;
    },
    createSession(input: StripeCheckoutInput) {
      if (!input.idempotencyKey || !input.expiresAt) {
        throw new Error("Stripe checkout requires a stable idempotency key and an expiration.");
      }
      return stripe.checkout.sessions.create(
        {
          mode: "payment",
          client_reference_id: input.orderDraftId,
          metadata: { ...input.metadata, checkoutAttemptId: input.orderDraftId },
          success_url: input.successUrl,
          cancel_url: input.cancelUrl,
          expires_at: input.expiresAt,
          customer_email: input.customerEmail,
          adaptive_pricing: { enabled: false },
          automatic_tax: { enabled: false },
          allow_promotion_codes: false,
          line_items: [
            {
              quantity: 1,
              price_data: {
                currency: input.amount.currency.toLowerCase(),
                unit_amount: input.amount.amount,
                product_data: { name: "Order total" },
              },
            },
          ],
        },
        { idempotencyKey: input.idempotencyKey },
      );
    },
    retrieveSession(id: string) {
      return stripe.checkout.sessions.retrieve(id);
    },
    retrievePaymentIntent(id: string) {
      return stripe.paymentIntents.retrieve(id);
    },
    expireSession(id: string) {
      return stripe.checkout.sessions.expire(
        id,
        {},
        { idempotencyKey: `tancommerce-expire-${id}` },
      );
    },
  };
}

/** Stripe secrets are read from the server environment. */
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
  initHostedCheckout: async (input) => {
    const session = await createStripeCheckoutClient().createSession(input);
    return { provider: "stripe", sessionId: session.id, url: session.url ?? undefined };
  },
  refund: async () => {
    throw new Error(
      "stripePaymentProvider.refund is not implemented yet (phase: checkout + Stripe).",
    );
  },
  verifyWebhook: async (input) => {
    const event = await verifyStripeEvent(input);
    return event ? { id: event.id, type: event.type, data: event.data } : null;
  },
};

export function registerStripeProvider(): void {
  registerPaymentProvider(stripePaymentProvider);
}
