import Stripe from "stripe";
import { CmsError } from "@tanstack/cms-core";
import { inspectStripeRefund, submitStripeRefundOnce } from "./stripe-refund.ts";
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
  customerId?: string;
  transferGroup?: string;
  paymentElement?: boolean;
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
  if (typeof secretKey !== "string") {
    throw new CmsError("Stripe checkout is not configured.", "NOT_CONFIGURED");
  }
  const key = secretKey.trim();
  const mode = /^(?:sk|rk)_(test|live)_/.exec(key)?.[1];
  if (!key || !mode) {
    throw new CmsError("Stripe checkout is not configured.", "NOT_CONFIGURED");
  }
  const stripe = new Stripe(key, {
    httpClient: Stripe.createFetchHttpClient(),
    maxNetworkRetries: 2,
    timeout: 10_000,
  });
  async function prepareRefund(input: {
    checkoutAttemptId: string;
    sessionId: string;
    paymentIntentId: string;
    paymentAmount: number;
    amount: number;
    currency: string;
    requestKey: string;
  }) {
    if (
      !/^pi_[a-zA-Z0-9_]+$/.test(input.paymentIntentId) ||
      !/^cs_(?:test|live)_[a-zA-Z0-9]+$/.test(input.sessionId) ||
      !input.checkoutAttemptId ||
      !/^[A-Z]{3}$/.test(input.currency) ||
      !Number.isSafeInteger(input.paymentAmount) ||
      !Number.isSafeInteger(input.amount) ||
      input.amount <= 0 ||
      input.paymentAmount <= 0 ||
      input.amount > input.paymentAmount
    ) {
      return null;
    }
    const session = await stripe.checkout.sessions.retrieve(input.sessionId);
    const sessionIntent =
      typeof session.payment_intent === "string"
        ? session.payment_intent
        : session.payment_intent?.id;
    if (
      session.id !== input.sessionId ||
      session.livemode !== (mode === "live") ||
      session.mode !== "payment" ||
      session.status !== "complete" ||
      session.payment_status !== "paid" ||
      session.client_reference_id !== input.checkoutAttemptId ||
      session.metadata?.checkoutAttemptId !== input.checkoutAttemptId ||
      session.amount_total !== input.paymentAmount ||
      session.currency?.toUpperCase() !== input.currency ||
      sessionIntent !== input.paymentIntentId
    ) {
      return null;
    }
    const intent = await stripe.paymentIntents.retrieve(input.paymentIntentId);
    const latestCharge = intent.latest_charge;
    const chargeId = typeof latestCharge === "string" ? latestCharge : latestCharge?.id;
    if (
      intent.id !== input.paymentIntentId ||
      intent.status !== "succeeded" ||
      intent.amount_received !== input.paymentAmount ||
      intent.currency.toUpperCase() !== input.currency ||
      !chargeId
    ) {
      return null;
    }
    const account = await stripe.accounts.retrieveCurrent();
    if (!/^acct_[a-zA-Z0-9]+$/.test(account.id)) {
      return null;
    }
    return {
      scope: {
        // The shared low-level refund validator requires a namespace. This identifies the
        // core single-store path; marketplace operations keep their own configured scope.
        marketplace: "tancommerce-single-store",
        account: account.id,
        environment: mode === "live" ? ("live" as const) : ("test" as const),
      },
      secretKey: key,
      chargeId,
      paymentIntentId: input.paymentIntentId,
      paymentAmount: input.paymentAmount,
      amount: input.amount,
      currency: input.currency,
      requestKey: input.requestKey,
    };
  }
  return {
    livemode: mode === "live",
    async accountId() {
      const account = await stripe.accounts.retrieveCurrent();
      return account.id;
    },
    retrieveDispute(id: string) {
      return stripe.disputes.retrieve(id);
    },
    listSessionsForPaymentIntent(intentId: string) {
      return stripe.checkout.sessions.list({ payment_intent: intentId, limit: 2 });
    },
    listPaidInvoicePayments(intentId: string) {
      return stripe.invoicePayments.list({
        payment: { type: "payment_intent", payment_intent: intentId },
        status: "paid",
        limit: 2,
      });
    },
    retrieveSubscription(id: string) {
      return stripe.subscriptions.retrieve(id);
    },
    retrieveInvoice(id: string) {
      return stripe.invoices.retrieve(id);
    },
    retrieveConnectPayout(account: string, payout: string) {
      return stripe.payouts.retrieve(payout, {}, { stripeAccount: account });
    },
    createSession(input: StripeCheckoutInput) {
      if (!input.idempotencyKey || !input.expiresAt) {
        throw new Error("Stripe checkout requires a stable idempotency key and an expiration.");
      }
      if (input.customerId && !/^cus_[a-zA-Z0-9]+$/.test(input.customerId)) {
        throw new Error("Stripe checkout requires a valid configured Customer ID.");
      }
      if (input.transferGroup && !/^order-[a-f0-9]{64}$/.test(input.transferGroup)) {
        throw new Error("Invalid marketplace transfer group.");
      }
      return stripe.checkout.sessions.create(
        {
          mode: "payment",
          client_reference_id: input.orderDraftId,
          metadata: { ...input.metadata, checkoutAttemptId: input.orderDraftId },
          ...(input.paymentElement
            ? { ui_mode: "elements" as const, return_url: input.successUrl }
            : { success_url: input.successUrl, cancel_url: input.cancelUrl }),
          expires_at: input.expiresAt,
          customer: input.customerId,
          customer_email: input.customerId ? undefined : input.customerEmail,
          saved_payment_method_options: input.customerId
            ? { allow_redisplay_filters: ["always"] }
            : undefined,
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
    async submitRefundOnce(input: {
      checkoutAttemptId: string;
      sessionId: string;
      paymentIntentId: string;
      paymentAmount: number;
      amount: number;
      currency: string;
      requestKey: string;
    }) {
      try {
        const prepared = await prepareRefund(input);
        if (!prepared) {
          return { status: "not_started" as const };
        }
        return await submitStripeRefundOnce(prepared);
      } catch {
        return { status: "not_started" as const };
      }
    },
    async inspectRefund(input: {
      checkoutAttemptId: string;
      sessionId: string;
      paymentIntentId: string;
      paymentAmount: number;
      amount: number;
      currency: string;
      requestKey: string;
    }) {
      try {
        const prepared = await prepareRefund(input);
        if (!prepared) {
          return { status: "unresolved" as const };
        }
        return await inspectStripeRefund(prepared);
      } catch {
        return { status: "unresolved" as const };
      }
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
