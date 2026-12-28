import { readStripeMarketplaceRouting } from "./marketplace-onboarding.ts";
import { hasStripeBillingSignup, hasStripeBillingSubscription } from "./stripe-billing-store.ts";
import { createHash } from "node:crypto";
import { CmsError } from "@tanstack/cms-core";
import { enqueueEvent, kickDispatch } from "@tanstack/cms-core/server";
import { stripeDisputeAlertEvent } from "./stripe-dispute-alert.ts";
import { z } from "zod";
import type { StripeCheckoutClient } from "./checkout-capture.ts";
import { getCheckoutStorage, readReservation } from "./checkout-store.ts";
import {
  checkoutAttemptCollection,
  orderCollection,
  stripeOrderDisputeCollection,
} from "./collections/index.ts";
import { hasMarketplaceState } from "./marketplace-state.ts";
import { hasCapturedOrderPayment } from "./order-payment-state.ts";
import { putTransactionalDocument } from "./transactional-document.ts";

export const stripeOrderDisputeEvent = z.enum([
  "charge.dispute.created",
  "charge.dispute.updated",
  "charge.dispute.closed",
]);

const noticeSchema = z.object({
  id: z.string().regex(/^evt_[a-zA-Z0-9]+$/),
  created: z.int().positive(),
  livemode: z.boolean(),
  data: z.object({
    object: z.object({ object: z.literal("dispute"), id: z.string().regex(/^du_[a-zA-Z0-9]+$/) }),
  }),
});

const paymentIntentId = z.string().regex(/^pi_[a-zA-Z0-9_]+$/);
const disputeSchema = z.object({
  object: z.literal("dispute"),
  id: z.string(),
  livemode: z.boolean(),
  payment_intent: z.union([paymentIntentId, z.object({ id: paymentIntentId })]).nullable(),
  amount: z.int().positive(),
  currency: z.string().regex(/^[a-z]{3}$/),
  status: z.string().regex(/^[a-z_]+$/),
  reason: z
    .string()
    .max(64)
    .regex(/^[a-z_]+$/)
    .optional(),
  evidence_details: z.object({ due_by: z.int().nonnegative().max(253_402_300_799).nullable() }),
});

function stripeId(value: string | { id: string } | null | undefined) {
  return typeof value === "string" ? value : value?.id;
}

async function attributeSubscriptionPayment(
  stripe: StripeCheckoutClient,
  account: string,
  intentId: string,
  dispute: z.infer<typeof disputeSchema>,
) {
  const page = await stripe.listPaidInvoicePayments(intentId);
  const payment = page.data[0];
  if (
    page.has_more ||
    page.data.length !== 1 ||
    !payment ||
    payment.object !== "invoice_payment" ||
    payment.status !== "paid" ||
    payment.livemode !== dispute.livemode ||
    payment.currency !== dispute.currency ||
    typeof payment.amount_paid !== "number" ||
    payment.amount_paid < dispute.amount ||
    payment.payment.type !== "payment_intent" ||
    stripeId(payment.payment.payment_intent) !== intentId
  ) {
    return null;
  }
  const invoiceId = stripeId(payment.invoice);
  if (!invoiceId || !/^in_[a-zA-Z0-9]+$/.test(invoiceId)) {
    return null;
  }
  const invoice = await stripe.retrieveInvoice(invoiceId);
  const subscriptionId = stripeId(invoice.parent?.subscription_details?.subscription);
  const customerId = stripeId(invoice.customer);
  if (
    invoice.id !== invoiceId ||
    invoice.livemode !== dispute.livemode ||
    (invoice.billing_reason !== "subscription_cycle" &&
      invoice.billing_reason !== "subscription_create") ||
    invoice.status !== "paid" ||
    invoice.currency !== dispute.currency ||
    !subscriptionId ||
    !customerId
  ) {
    return null;
  }
  const scope = { account, livemode: dispute.livemode };
  const invoiceKind =
    invoice.billing_reason === "subscription_create" ? ("signup" as const) : ("renewal" as const);
  if (!(await hasStripeBillingSubscription(scope, subscriptionId, customerId))) {
    if (invoiceKind !== "signup") {
      return null;
    }
    const subscription = await stripe.retrieveSubscription(subscriptionId);
    if (
      subscription.id !== subscriptionId ||
      !(await hasStripeBillingSignup(scope, subscription, customerId))
    ) {
      return null;
    }
  }
  return { subscriptionId, invoiceId, invoiceKind };
}

type StripeIntent = Awaited<ReturnType<StripeCheckoutClient["retrievePaymentIntent"]>>;

function matchMarketplaceDispute(
  attempt: Parameters<typeof readStripeMarketplaceRouting>[0],
  attemptId: string,
  account: string,
  dispute: z.infer<typeof disputeSchema>,
  intent: StripeIntent,
) {
  const routing = z
    .object({ scope: z.object({ marketplace: z.string().min(1).max(256) }) })
    .safeParse(attempt.marketplaceRouting);
  if (!routing.success) {
    return null;
  }
  try {
    const route = readStripeMarketplaceRouting(attempt, attemptId, {
      marketplace: routing.data.scope.marketplace,
      account,
      environment: dispute.livemode ? "live" : "test",
    });
    const { quote } = readReservation(attempt);
    return intent.object === "payment_intent" &&
      intent.id === stripeId(dispute.payment_intent) &&
      intent.livemode === dispute.livemode &&
      intent.status === "succeeded" &&
      intent.currency === dispute.currency &&
      intent.amount_received === quote.payableAmount &&
      intent.transfer_group === route.transferGroup
      ? route.scope.marketplace
      : null;
  } catch {
    return null;
  }
}

async function isSettlingCheckout(
  stripe: StripeCheckoutClient,
  account: string,
  intentId: string,
  dispute: z.infer<typeof disputeSchema>,
) {
  const page = await stripe.listSessionsForPaymentIntent(intentId);
  const session = page.data[0];
  const attemptId = session?.metadata?.checkoutAttemptId;
  if (
    page.has_more ||
    page.data.length !== 1 ||
    !session ||
    session.object !== "checkout.session" ||
    session.mode !== "payment" ||
    session.payment_status !== "paid" ||
    session.livemode !== dispute.livemode ||
    stripeId(session.payment_intent) !== intentId ||
    session.currency !== dispute.currency ||
    !attemptId ||
    !/^checkout-[a-f0-9]{64}$/.test(attemptId) ||
    !session.id.startsWith(dispute.livemode ? "cs_live_" : "cs_test_")
  ) {
    return false;
  }
  const storage = await getCheckoutStorage();
  const attempt = await storage.getDocument(checkoutAttemptCollection.name, attemptId);
  if (
    !attempt ||
    attempt.deletedAt ||
    attempt.doc.stripeAccountId !== account ||
    attempt.doc.stripeIdempotencyKey !== `tancommerce-${attemptId}` ||
    (attempt.doc.stripeSessionId && attempt.doc.stripeSessionId !== session.id) ||
    !z.object({ livemode: z.literal(dispute.livemode) }).safeParse(attempt.doc.stripeSessionOptions)
      .success
  ) {
    return false;
  }
  if (
    hasMarketplaceState(attempt.doc) &&
    !matchMarketplaceDispute(
      attempt.doc,
      attemptId,
      account,
      dispute,
      await stripe.retrievePaymentIntent(intentId),
    )
  ) {
    return false;
  }
  const { quote, paymentStatus } = readReservation(attempt.doc);
  return (
    (paymentStatus === "pending" || paymentStatus === "paid") &&
    quote.currency === dispute.currency.toUpperCase() &&
    quote.payableAmount === session.amount_total &&
    dispute.amount <= (quote.payableAmount ?? 0)
  );
}

export async function observeStripeOrderDispute(event: unknown, stripe: StripeCheckoutClient) {
  const notice = noticeSchema.safeParse(event);
  if (!notice.success || stripe.livemode !== notice.data.livemode) {
    return;
  }

  const { id: eventId, created: eventCreated, livemode } = notice.data;
  const disputeId = notice.data.data.object.id;
  const stripeAccountId = await stripe.accountId();
  if (!/^acct_[a-zA-Z0-9]+$/.test(stripeAccountId)) {
    throw new CmsError("Stripe dispute account identity is unavailable.", "CONFLICT");
  }
  const id = createHash("sha256")
    .update(JSON.stringify([stripeAccountId, livemode, eventId]))
    .digest("hex");
  const collection = stripeOrderDisputeCollection.name;
  const storage = await getCheckoutStorage();
  if (await storage.getDocument(collection, id)) {
    return;
  }
  const dispute = disputeSchema.parse(await stripe.retrieveDispute(disputeId));
  if (dispute.id !== disputeId || dispute.livemode !== livemode) {
    throw new CmsError("Stripe dispute identity does not match the event.", "CONFLICT");
  }
  const intent = dispute.payment_intent;
  if (!intent) {
    return;
  }
  const currency = dispute.currency.toUpperCase();
  const dueBy = dispute.evidence_details.due_by;

  const intentId = stripeId(intent);
  if (!intentId) {
    return;
  }
  const findOrders = async (query: Pick<typeof storage, "queryDocuments">) => {
    return query.queryDocuments({
      collections: [orderCollection.name],
      where: [
        {
          field: "stripePaymentIntentId",
          value: intentId,
          scalar: true,
        },
      ],
      limit: 2,
    });
  };
  const initial = await findOrders(storage);
  const subscriptionPayment =
    initial.items.length === 0
      ? await attributeSubscriptionPayment(stripe, stripeAccountId, intentId, dispute)
      : null;
  if (
    initial.items.length === 0 &&
    !subscriptionPayment &&
    (await isSettlingCheckout(stripe, stripeAccountId, intentId, dispute))
  ) {
    return "awaiting_order" as const;
  }
  const initialOrder = initial.items.length === 1 ? initial.items[0] : undefined;
  const initialAttempt =
    typeof initialOrder?.doc.checkoutAttemptId === "string"
      ? await storage.getDocument(
          checkoutAttemptCollection.name,
          initialOrder.doc.checkoutAttemptId,
        )
      : null;
  const platformPayment =
    initialAttempt && hasMarketplaceState(initialAttempt.doc)
      ? await stripe.retrievePaymentIntent(intentId)
      : null;
  const queued = await storage.transaction(async (tx) => {
    const matches = await findOrders(tx);
    let target:
      | { orderId: string; marketplaceId?: string }
      | NonNullable<typeof subscriptionPayment>;
    if (matches.items.length === 0 && subscriptionPayment) {
      target = subscriptionPayment;
    } else {
      const order = matches.items.length === 1 ? matches.items[0] : undefined;
      if (
        !order ||
        order.deletedAt ||
        typeof order.doc.checkoutAttemptId !== "string" ||
        !hasCapturedOrderPayment(order.doc.paymentStatus)
      ) {
        return;
      }
      const attempt = await tx.getDocument(
        checkoutAttemptCollection.name,
        order.doc.checkoutAttemptId,
      );
      if (
        !attempt ||
        attempt.deletedAt ||
        attempt.doc.stripeAccountId !== stripeAccountId ||
        !z.object({ livemode: z.literal(livemode) }).safeParse(attempt.doc.stripeSessionOptions)
          .success
      ) {
        return;
      }
      const { quote, paymentStatus } = readReservation(attempt.doc);
      if (
        paymentStatus !== "paid" ||
        quote.currency !== currency ||
        dispute.amount > (quote.payableAmount ?? 0)
      ) {
        return;
      }
      if (hasMarketplaceState(order.doc) || hasMarketplaceState(attempt.doc)) {
        if (!platformPayment) {
          return "awaiting_order" as const;
        }
        const marketplaceId = matchMarketplaceDispute(
          attempt.doc,
          order.doc.checkoutAttemptId,
          stripeAccountId,
          dispute,
          platformPayment,
        );
        if (!marketplaceId) {
          return;
        }
        target = { orderId: order.id, marketplaceId };
      } else {
        target = { orderId: order.id };
      }
    }
    if (!tx.lockCollection) {
      throw new CmsError("Stripe dispute intake requires collection locks.", "NOT_CONFIGURED");
    }
    await tx.lockCollection(collection);
    if (await tx.getDocument(collection, id)) {
      return;
    }
    const previous = await tx.queryDocuments({
      collections: [collection],
      where: [
        { field: "disputeId", value: disputeId, scalar: true },
        { field: "stripeAccountId", value: stripeAccountId, scalar: true },
        { field: "livemode", value: livemode, scalar: true },
      ],
      limit: 1,
    });
    await putTransactionalDocument({
      tx,
      collection,
      id,
      title: disputeId,
      existing: null,
      expectedRevision: 0,
      document: {
        published: false,
        ...target,
        disputeId,
        stripeAccountId,
        livemode,
        eventId,
        eventCreated,
        status: dispute.status,
        ...(dispute.reason ? { reason: dispute.reason } : null),
        amount: dispute.amount,
        currency,
        ...(dueBy ? { evidenceDueAt: new Date(dueBy * 1000).toISOString() } : null),
      },
    });
    if (previous.items.length === 0) {
      return enqueueEvent(tx, {
        type: stripeDisputeAlertEvent,
        collection,
        documentId: id,
        actor: "tancommerce-stripe-dispute",
        occurredAt: new Date().toISOString(),
        payload: { observationId: id },
      });
    }
  });
  if (queued === "awaiting_order") {
    return queued;
  }
  if (queued) {
    kickDispatch();
  }
}
