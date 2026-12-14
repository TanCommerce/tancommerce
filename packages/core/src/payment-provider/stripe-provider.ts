import Stripe from "stripe";
import { CmsError } from "@tanstack/cms-core";
import { registerPaymentProvider, validatePaymentProviderScope } from "./registry.ts";
import type {
  HostedCheckoutInput,
  PaymentProvider,
  PaymentProviderScope,
  ScopedPaymentProvider,
  WebhookVerifyInput,
} from "./types.ts";

type StripeCheckoutInput = Omit<HostedCheckoutInput, "customerEmail"> & {
  customerEmail?: string;
  transferGroup?: string;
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

export function createStripeCheckoutClient(secretKey = process.env.STRIPE_SECRET_KEY) {
  const key = secretKey?.trim();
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
      if (input.transferGroup && !/^order-[a-f0-9]{64}$/.test(input.transferGroup)) {
        throw new Error("Invalid marketplace transfer group.");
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
          allowed_payment_method_types: input.transferGroup ? ["card"] : undefined,
          payment_intent_data: input.transferGroup
            ? { transfer_group: input.transferGroup }
            : undefined,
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
    onPageCheckout: false,
    refunds: false,
    subscriptions: false,
    connect: false,
    splits: false,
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

/** Bind server-held Stripe credentials to one host-selected account and environment. */
export function createStripePaymentProvider(options: {
  scope: PaymentProviderScope;
  secretKey: string;
}): ScopedPaymentProvider {
  const scope = Object.freeze(validatePaymentProviderScope(options.scope));
  const stripe = createStripeCheckoutClient(options.secretKey);
  if (stripe.livemode !== (scope.environment === "live")) {
    throw new Error("Stripe key does not match the configured environment");
  }
  return {
    ...stripePaymentProvider,
    scope,
    initHostedCheckout: async (input) => {
      if ((await stripe.accountId()) !== scope.account) {
        throw new Error("Stripe account does not match the configured account");
      }
      const session = await stripe.createSession(input);
      const url = session.url ? URL.parse(session.url) : null;
      if (
        !/^cs_(?:test|live)_[a-zA-Z0-9]+$/.test(session.id) ||
        !session.id.startsWith(stripe.livemode ? "cs_live_" : "cs_test_") ||
        session.livemode !== stripe.livemode ||
        session.mode !== "payment" ||
        session.metadata?.checkoutAttemptId !== input.orderDraftId ||
        session.amount_total !== input.amount.amount ||
        session.currency?.toUpperCase() !== input.amount.currency.toUpperCase() ||
        session.expires_at !== input.expiresAt ||
        session.status !== "open" ||
        !url ||
        url.protocol !== "https:" ||
        url.username ||
        url.password
      ) {
        throw new Error("Stripe session does not match the requested checkout");
      }
      return { provider: "stripe", sessionId: session.id, url: url.toString() };
    },
  };
}

export function registerStripeProvider(): void {
  registerPaymentProvider(stripePaymentProvider);
}
