import type Stripe from "stripe";
import { z } from "zod";
import { getMailAdapter, noopMailAdapter } from "./mail.ts";
import { verifyStripeEvent } from "./payment-provider/stripe-provider.ts";
import { readWebhookBody } from "./webhook-body.ts";

const stripePrice = z.string().regex(/^price_[a-zA-Z0-9]+$/);
const stripeCustomer = z.string().regex(/^cus_[a-zA-Z0-9]+$/);
const stripeSubscription = z.string().regex(/^sub_[a-zA-Z0-9]+$/);
const stripeInvoice = z.string().regex(/^in_[a-zA-Z0-9]+$/);
const httpsUrl = z.url({ protocol: /^https$/ });

export const stripeTrialDays = z.int().positive().max(730).optional();

/** Call after authorizing the shopper and resolving a recurring Price on the server. */
export async function startStripeSubscription(
  stripe: Pick<Stripe, "checkout">,
  input: {
    priceId: string;
    trialDays?: number;
    customerId: string;
    successUrl: string;
    cancelUrl: string;
    requestId: string;
  },
) {
  const price = stripePrice.parse(input.priceId);
  const customer = stripeCustomer.parse(input.customerId);
  const requestId = z.uuid().parse(input.requestId);
  const trialDays = stripeTrialDays.parse(input.trialDays);
  const session = await stripe.checkout.sessions.create(
    {
      mode: "subscription",
      allowed_payment_method_types: ["card"],
      subscription_data: {
        metadata: { tancommerceSignup: requestId },
        ...(trialDays === undefined ? null : { trial_period_days: trialDays }),
      },
      ...(trialDays === undefined ? null : { payment_method_collection: "always" }),
      customer,
      line_items: [{ price, quantity: 1 }],
      success_url: httpsUrl.parse(input.successUrl),
      cancel_url: httpsUrl.parse(input.cancelUrl),
    },
    { idempotencyKey: `tancommerce-subscription-${requestId}` },
  );
  return { id: session.id, url: httpsUrl.parse(session.url) };
}

export type StripeSubscriptionWebhookOptions = {
  stripe: Pick<Stripe, "subscriptions" | "invoices">;
  webhookSecret: string;
  livemode: boolean;
  findRefundInvoice?: (refundId: string) => Promise<string | null>;
  /**
   * Persist the current snapshot and return the authorized billing email.
   * Bind against a server-owned Stripe customer and plan. Resolve null for an
   * unrelated subscription and throw for transient persistence failures. Return
   * the current invoice URL when the callback re-reads the invoice.
   */
  reconcile: (
    subscription: Stripe.Subscription,
    invoice?: Stripe.Invoice,
    refreshRefunds?: boolean,
  ) => Promise<{
    email: string;
    invoiceUrl?: string;
    paidInvoiceKind?: "signup" | "renewal";
  } | null>;
};

const lifecycleEvents = new Set([
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
  "customer.subscription.paused",
  "customer.subscription.resumed",
  "customer.subscription.pending_update_applied",
  "customer.subscription.pending_update_expired",
]);

function objectId(object: string | { id: string } | null | undefined) {
  return typeof object === "string" ? object : object?.id;
}

/** Mount on a Stripe Billing webhook endpoint for a single Stripe account. */
export async function handleStripeSubscriptionWebhook(
  request: Request,
  options: StripeSubscriptionWebhookOptions,
): Promise<Response> {
  if (request.method !== "POST") {
    return new Response(null, { status: 405, headers: { allow: "POST" } });
  }
  if (!options.webhookSecret.trim()) {
    return new Response(null, { status: 503 });
  }
  const body = await readWebhookBody(request);
  if (body.kind !== "ok") {
    return new Response(null, { status: body.kind === "too_large" ? 413 : 400 });
  }
  const event = await verifyStripeEvent({
    rawBody: body.bytes,
    signatureHeader: request.headers.get("stripe-signature"),
    secret: options.webhookSecret,
  });
  if (!event) {
    return new Response(null, { status: 400 });
  }
  if (event.account || event.livemode !== options.livemode) {
    return new Response(null, { status: 204 });
  }

  try {
    const object = event.data.object;
    if (lifecycleEvents.has(event.type) && object.object === "subscription") {
      const id = stripeSubscription.parse(object.id);
      const subscription = await options.stripe.subscriptions.retrieve(id);
      if (subscription.id === id && subscription.livemode === options.livemode) {
        await options.reconcile(subscription);
      }
    } else if (
      (event.type === "invoice.payment_failed" || event.type === "invoice.paid") &&
      object.object === "invoice"
    ) {
      await reconcileInvoice(stripeInvoice.parse(object.id), event.type, options);
    } else if (
      options.findRefundInvoice &&
      (event.type === "refund.created" ||
        event.type === "refund.updated" ||
        event.type === "refund.failed") &&
      object.object === "refund" &&
      /^re_[a-zA-Z0-9]+$/.test(object.id)
    ) {
      const invoiceId = await options.findRefundInvoice(object.id);
      if (invoiceId) {
        await reconcileInvoice(stripeInvoice.parse(invoiceId), "refund", options);
      }
    }
    return new Response(null, { status: 204 });
  } catch {
    return new Response(null, { status: 503 });
  }
}

async function reconcileInvoice(
  id: string,
  eventType: "invoice.payment_failed" | "invoice.paid" | "refund",
  options: StripeSubscriptionWebhookOptions,
) {
  const invoice = await options.stripe.invoices.retrieve(id);
  const subscriptionId = stripeSubscription.safeParse(
    objectId(invoice.parent?.subscription_details?.subscription),
  );
  if (invoice.id !== id || invoice.livemode !== options.livemode || !subscriptionId.success) {
    return;
  }
  const subscription = await options.stripe.subscriptions.retrieve(subscriptionId.data);
  if (
    subscription.id !== subscriptionId.data ||
    subscription.livemode !== options.livemode ||
    !invoice.customer ||
    objectId(invoice.customer) !== objectId(subscription.customer)
  ) {
    return;
  }
  if (eventType === "refund") {
    await options.reconcile(subscription, invoice, true);
    return;
  }
  const billing = await options.reconcile(subscription, invoice);
  if (eventType === "invoice.paid" && invoice.status === "paid" && billing?.paidInvoiceKind) {
    const adapter = getMailAdapter();
    const email = z.email().safeParse(billing.email);
    if (adapter !== noopMailAdapter && email.success) {
      const signup = billing.paidInvoiceKind === "signup";
      const url = URL.parse(billing.invoiceUrl ?? "");
      const text = signup ? "Your subscription has started." : "Your subscription has renewed.";
      await adapter.send({
        to: email.data,
        subject: signup ? "Your subscription has started" : "Your subscription has renewed",
        text:
          url?.origin === "https://invoice.stripe.com"
            ? `${text} View your invoice on Stripe: ${url.href}`
            : text,
        idempotencyKey: `tancommerce-subscription-${billing.paidInvoiceKind}-${id}`,
      });
    }
    return;
  }
  if (
    eventType !== "invoice.payment_failed" ||
    !billing ||
    billing.paidInvoiceKind ||
    invoice.status !== "open"
  ) {
    return;
  }

  const url = URL.parse(billing.invoiceUrl ?? invoice.hosted_invoice_url ?? "");
  const email = z.email().safeParse(billing.email);
  if (url?.origin !== "https://invoice.stripe.com" || !email.success) {
    return;
  }
  const adapter = getMailAdapter();
  if (adapter === noopMailAdapter) {
    throw new Error("Subscription mail adapter is unavailable.");
  }
  await adapter.send({
    to: email.data,
    subject: "Your subscription payment needs attention",
    text: `Update your payment details or pay your invoice securely on Stripe: ${url.href}`,
    idempotencyKey: `tancommerce-subscription-dunning-${id}`,
  });
}
